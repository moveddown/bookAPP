import { planBlueprintGenerationCost } from '../../../src/services/workflows/blueprint-batch-policy'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import contextLengthSamples from '../../llm/__tests__/provider-context-length-samples.json'
import { initializeLegacyBaselineSchema } from '../../migrations/baseline-schema'
import { getDesktopMigrationRegistry, CURRENT_DESKTOP_SCHEMA_VERSION } from '../../migrations/desktop-registry'
import { SqliteSchemaAdapter } from '../../migrations/sqlite-schema-adapter'
import { migrateSchema } from '../../migrations/runner'
import { createMainGenerationOwner, ProviderContextLengthError, safeGenerationModelReceipt } from '../main-generation-owner'
import { batchRootBudget, buildMainGenerationPlan, MAIN_GENERATION_POLICY, newMainGenerationPolicy, readMainGenerationPolicy, resolveMaterialBudget } from '../main-generation-plan'
import { createModelExecutionLeaseReceipt, ModelExecutionLeaseRegistry } from '../model-execution-lease'
import * as providerPresets from '../../../src/shared/provider-presets'
import * as modelProfileDraft from '../../../src/shared/model-profile-draft'
import { resolveContextWindow, withLearnedContextWindow } from '../../../src/shared/model-profile-draft'
import { buildGenerationSourceBinding, planningBlueprintSourceHash, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { getBuiltinPromptTemplate } from '../../../src/services/builtin-prompt-templates'
import { readBuiltinWritingSkill } from '../../../src/shared/builtin-writing-skills'
import type { ArchitecturePlanningIntent, BeginGenerationRequest, MaterialDecisionReceipt } from '../../../src/shared/generation-owner-contract'
import { generationOutputContract, MAX_BATCH_CHAPTERS } from '../../../src/shared/generation-owner-contract'
import { GenerationRunRepository, textHash } from '../../repositories/generation-run-repository'
import type { GenerationTask } from '../../../src/services/generation/generation-harness'
import { createMainOwnedGenerationRuntime, type MainGenerationSnapshot, type MainGenerationTransport } from '../../../src/services/generation/generation-runtime'
import { formatGenerationBudgetDiagnostic } from '../../../src/services/generation/prompt-budget-failure'
import { composeVisibleContinuation } from '../../../src/shared/visible-continuation'
import { sanitizeDraftText, DRAFT_VISIBLE_TEXT_VERSION, type DraftVisibleTextVersion } from '../../../src/shared/draft-visible-text'
import { DRAFT_RECONCILE_PURPOSE, parseDraftReconciliation, renderDraftReconciliationBlock } from '../../../src/shared/draft-reconciliation'
import { DRAFT_SHORT_OUTLINE_PURPOSE, draftShortOutlineBlock } from '../../../src/shared/draft-short-outline'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { registerAsReopenDraft } from '../../../test/helpers/reopened-draft'
import { PostProcessRepository } from '../../repositories/post-process-repository'
import { RevisionRepository } from '../../repositories/revision-repository'
import { DraftRepository } from '../../repositories/draft-repository'
import { reopenFinalizedChapter } from '../chapter-reopen-service'
import { ChapterDeletionService } from '../chapter-deletion-service'
import { GenerationDraftEffects } from '../generation-draft-effects'
import { sanitizePortableDatabase } from '../project-archive-service'
import { admitGenerationLedger } from '../../repositories/generation-ledger-admission'
import { ImportGeneration } from '../import-generation'
import { damageLedger, failingCalls as failingLedgerCalls, rootCount } from './ledger-seal-fixture'
import { bindingReads, countBySource, recordExecutions } from './statement-log'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { GenerationKnowledgeSnapshot } from '../../../src/shared/generation-knowledge'
import type { MainGenerationRunHandle } from '../../../src/services/generation/generation-runtime'
import type { GenerationRunServiceDependencies } from '../generation-run-service'
import { getProjectDb, getCurrentProjectPath } from '../../database'
import { ProjectClearRepository } from '../../repositories/project-clear-repository'
import { CANONICAL_PROJECT_DIRECTORY } from '../../../src/shared/project-format'
import { BlueprintRepository, type BlueprintData, type BlueprintRangeCommitRequest } from '../../repositories/blueprint-repository'
import { CharacterRosterRepository, commitCharacterIdentities, refreshCharacterIdentityProjection } from '../../repositories/character-roster-repository'
import { readContinuityNodesWithCurrentNames } from '../../repositories/character-continuity-repository'
import { commitAuthorCharacterRoster } from '../character-roster-author'
import { findBlueprintContinuityRisks } from '../../../src/shared/consistency-preflight'
import { proveCharacterProposal } from '../generation-character-proposal-proof'
import { CHARACTER_DETAIL_DESCRIPTION_FIELDS, CHARACTER_STATE_TEXT_FIELDS } from '../../../src/shared/character-proposal-parser'
import { PLOT_OUTLINE_CONTENT, PLOT_OUTLINE_PROTOCOL, joinPlotOutlineEntries, plotOutlinePurpose, plotOutlineRequestContract, planningTargetInstruction, renderPlotOutlineSynopsis, renderPlotOutlineRange, type PlotOutlineProgress } from '../../../src/shared/plot-outline-contract'
import { synopsisForDraftChapter } from '../../../src/services/workflows/commands/generate-draft.command'
import { parseTextBlueprintsStrict } from '../../../src/services/workflows/directory-workflow'
import { ProjectCoreRepository, type ProjectCoreSynopsisCommitRequest } from '../../repositories/project-core-repository'
import { shown } from '../../../src/i18n/__tests__/shown-locale'
import { displayedErrorMessage, isRegisteredErrorCode } from '../../../src/i18n/app-errors'
vi.mock('../../database', () => ({ getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanups: (() => void)[] = []
afterEach(() => { vi.unstubAllGlobals(); for (const cleanup of cleanups.splice(0)) cleanup() })
const task = { purpose: 'chapter-draft', output: 'visible-text' as const, messages: [{ role: 'user' as const, content: '保留作者事实，创作中文段落。' }] }
function fixture(dispatch?: GenerationRunServiceDependencies['dispatch'], silicon = false,
  onReasoning?: (event: { projectId: string; epoch: string; rootActionId: string; runId: string; attemptId: string; text: string }) => void,
  onSnapshot?: import('../main-generation-owner').MainGenerationOwnerDependencies['onSnapshot']) {
  const base = path.resolve('.runtime/.cache/novel-quality-modernization/s05-owner-tests')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'owner-'))
  const projectStorageRoot = path.join(root, 'project'), globalDataRoot = path.join(root, 'global')
  fs.mkdirSync(projectStorageRoot); fs.mkdirSync(globalDataRoot)
  let db = new Database(path.join(root, 'project.db'))
  db.pragma('journal_mode = WAL')
  vi.mocked(getProjectDb).mockImplementation(() => db)
  initializeLegacyBaselineSchema(db)
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec("INSERT INTO project_core(id,project_name,global_guidance) VALUES('main','合成小说','保持原文'); INSERT INTO blueprints(chapter_number,title) VALUES(1,'第一章')")
  let epoch = 'epoch-1', current = true
  const model: ModelProfile = { id: 'model', name: '合成模型', provider: silicon ? 'siliconflow' : 'openai', protocol: 'openai',
    modelName: silicon ? 'deepseek-ai/DeepSeek-V4-Flash' : 'gpt-4.1', apiKey: 'synthetic-private-key',
    baseUrl: silicon ? 'https://api.siliconflow.cn/v1' : 'https://api.openai.com/v1', temperature: 0.7, maxTokens: 2048, purposes: ['generation'],
    capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: false, usage: true } }
  const modelSource: { load: () => ModelProfile | null } = { load: () => model }
  const makeOwner = () => {
    const capturedDb = db, capturedEpoch = epoch
    const sourceDeps = { db: capturedDb, projectStorageRoot, globalDataRoot,
      readBuiltinPrompt: (key: string, language: 'zh-CN' | 'en-US') => JSON.stringify(getBuiltinPromptTemplate(key, language)), readBuiltinSkill: readBuiltinWritingSkill }
    return createMainGenerationOwner({ database: capturedDb, projectId: 'project', epoch: capturedEpoch,
      assertCurrent: () => { if (!current || capturedEpoch !== epoch || capturedDb !== db) throw new Error('GENERATION_EPOCH_STALE') },
      leases: new ModelExecutionLeaseRegistry({ loadModel: () => model }), loadModel: () => modelSource.load(), dispatch,
      rememberContextWindow: (_snapshot, tokens) => { Object.assign(model, withLearnedContextWindow(model, tokens)) },
      onReasoning,
      onSnapshot,
      buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(sourceDeps, { ...selection, projectId: 'project', epoch: capturedEpoch,
        modelReceipt, policy, outputContract: generationOutputContract(selection) }).binding,
      rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(sourceDeps, previous, capturedEpoch, modelReceipt, readMainGenerationPolicy(previous.sourceManifest.policy)).binding,
    })
  }
  const owners = [makeOwner()]
  cleanups.push(() => { for (const owner of owners) { try { owner.suspendForProjectClose() } catch { /* injected disk error retains tail */ } }
    if (db.open) db.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const begin: BeginGenerationRequest = { operation: 'chapter-draft', uiActionNonce: 'click', modelId: model.id, chapterNumber: 1,
    selectedDraftIds: [], selectedFinalizedDraftIds: [], promptKeys: ['first_chapter_draft'], skillStages: [], output: 'visible-text' }
  return { root, model, modelSource, get db() { return db }, owner: owners[0], begin,
    invalidate: () => { current = false },
    reopen: ({ crashed = false } = {}) => { if (!crashed) owners.at(-1)!.suspendForProjectClose(); db.close(); db = new Database(path.join(root, 'project.db')); admitGenerationLedger(db); epoch = `epoch-${owners.length + 1}`;
      const owner = makeOwner(); owners.push(owner); return owner },
  }
}
function syntheticStream(includeUsage = true) {
  const fetch = vi.fn<(url: string, options: RequestInit) => Promise<{ ok: boolean; body: ReadableStream<Uint8Array> }>>(async () => ({ ok: true, body: new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"隐藏推理","content":" 正文\\n"},"finish_reason":"stop"}]}\n\n'
      + (includeUsage ? 'data: {"choices":[],"usage":{"prompt_tokens":50,"completion_tokens":12,"total_tokens":62}}\n\n' : '') + 'data: [DONE]\n\n'))
    controller.close()
  } }) }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
function outlineTask(progress: PlotOutlineProgress): GenerationTask {
  if (progress.cursor.kind !== 'request') throw new Error('TEST_EXPECTED_OUTLINE_REQUEST')
  const { chapterNumber, attempt } = progress.cursor
  return { purpose: plotOutlinePurpose(chapterNumber, attempt), output: 'visible-text', reasoningStage: 'planning',
    messages: [{ role: 'user', content: `原始作者事实\n\n${plotOutlineRequestContract(progress, chapterNumber, attempt)}` }] }
}
function outlineSelection(f: ReturnType<typeof fixture>, to: number, from = 1): BeginGenerationRequest {
  return { operation: 'generate-plot-outline', uiActionNonce: 'outline', modelId: f.model.id, selectedDraftIds: [], selectedFinalizedDraftIds: [],
    promptKeys: ['synopsis'], skillStages: ['planning'], output: 'visible-text',
    authorInputs: [{ id: 'architecture:author-config', text: JSON.stringify({ totalChapters: to }) },
      { id: 'architecture:planning-intent', text: JSON.stringify({ version: 'architecture-action-v1', priorSteps: [], synopsisRange: { from, to } }) }] }
}
function acceptOutline(owner: ReturnType<typeof fixture>['owner'], handle: Parameters<typeof owner.read>[0]) {
  const view = owner.read(handle), progress = view.plotOutline!
  if (progress.cursor.kind !== 'accept') throw new Error('TEST_EXPECTED_OUTLINE_ACCEPT')
  const text = joinPlotOutlineEntries(progress.composition?.text ?? '', progress.cursor.text)
  return owner.composeVisible(handle, [...(progress.composition?.artifactIds ?? []), ...progress.cursor.artifactIds], textHash(text), PLOT_OUTLINE_PROTOCOL)
}
const outlineEntry = (chapter: number) => `## 第${chapter}章：线索${chapter}\n林岚确认第${chapter}份证词，与同伴商议下一步。`
function freezeLegacyOutline(f: ReturnType<typeof fixture>, runId: string, legacy: string) {
  f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.sourceManifest.plotOutlineSource.core.synopsis',?) WHERE run_id=?").run(legacy, runId)
  f.db.prepare('UPDATE project_core SET synopsis=?').run(legacy)
  const frozen = new GenerationRunRepository(() => f.db).get(runId).binding
  const rebuilt = rebuildGenerationSourceBinding({ db: f.db, projectStorageRoot: path.join(f.root, 'project'), globalDataRoot: path.join(f.root, 'global'),
    readBuiltinPrompt: (key, language) => JSON.stringify(getBuiltinPromptTemplate(key, language)), readBuiltinSkill: readBuiltinWritingSkill },
  frozen, frozen.epoch, undefined, readMainGenerationPolicy(frozen.sourceManifest.policy)).binding
  const fingerprint = JSON.stringify(rebuilt.fingerprint)
  f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.fingerprint',json(?),'$.contextSnapshotId',?,'$.sourceRefs',json(?)) WHERE run_id=?")
    .run(fingerprint, rebuilt.contextSnapshotId, JSON.stringify(rebuilt.sourceRefs), runId)
  f.db.prepare("UPDATE generation_artifacts SET artifact_json=json_set(artifact_json,'$.fingerprint',json(?)) WHERE run_id=?").run(fingerprint, runId)
  f.db.prepare("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.artifactIdentity.fingerprint',json(?)) WHERE run_id=? AND json_extract(usage_receipt_json,'$.artifactIdentity') IS NOT NULL").run(fingerprint, runId)
}

function openAggregateRun(f: ReturnType<typeof fixture>, selection: BeginGenerationRequest) {
  const inputs = selection.authorInputs!
  const intent = JSON.parse(inputs.find(item => item.id === 'architecture:planning-intent')?.text ?? 'null') as ArchitecturePlanningIntent | null
  const requestedRange = JSON.parse(inputs.find(item => item.id === 'directory:requested-range')?.text ?? 'null') as { mode: 'full'; startChapter: number; endChapter: number } | null
  const small = { ...selection, operation: 'chapter-draft', authorInputs: [] }
  const base = newMainGenerationPolicy(small, f.model)
  const requests = Math.max(32, intent ? 2 * (intent.synopsisRange!.to - intent.synopsisRange!.from + 1) : planBlueprintGenerationCost(requestedRange!.endChapter - requestedRange!.startChapter + 1).recoveryCallBound)
  const policy = { ...base, budget: { ...base.budget, maxPhysicalRequests: requests,
    maxTokenLiability: base.budget.maxTokenLiability / base.budget.maxPhysicalRequests * requests, maxActiveElapsedMs: requests * 112500 },
    planning: intent ? { kind: 'architecture' as const, intent, outlineProtocol: PLOT_OUTLINE_PROTOCOL, outlineContent: PLOT_OUTLINE_CONTENT }
      : { kind: 'directory' as const, requestedRange: requestedRange! } }
  const binding = buildGenerationSourceBinding({ db: f.db, projectStorageRoot: path.join(f.root, 'project'), globalDataRoot: path.join(f.root, 'global'),
    readBuiltinPrompt: (key, language) => JSON.stringify(getBuiltinPromptTemplate(key, language)), readBuiltinSkill: readBuiltinWritingSkill },
  { ...selection, projectId: 'project', epoch: 'epoch-1', modelReceipt: safeGenerationModelReceipt(createModelExecutionLeaseReceipt(f.model, { leaseId: 'aggregate', createdAt: 0, expiresAt: 1 })), policy, outputContract: selection.output }).binding
  const saved = new GenerationRunRepository(() => f.db).open({ ...binding, operation: selection.operation, uiActionNonce: selection.uiActionNonce,
    frozenInputHash: textHash(JSON.stringify([binding.fingerprint, binding.contextSnapshotId, selection.output])), budget: policy.budget })
  return f.owner.read({ projectId: 'project', epoch: 'epoch-1', rootActionId: saved.rootActionId, runId: saved.runId })
}
async function frozenAggregateRun(f: ReturnType<typeof fixture>, selection: BeginGenerationRequest) {
  const run = openAggregateRun(f, selection)
  new GenerationRunRepository(() => f.db).pause(run.handle.rootActionId)
  return f.owner.resume(run.handle)
}

describe('chapter outline main authority', () => {
  it.each(['zero-attempt', 'unknown-attempt'] as const)('saves author recovery after %s and freezes the old run without changing its six binding fields or liabilities', async mode => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => ({ finishReason: null, usage: null }))
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 3))
    const repository = new GenerationRunRepository(() => f.db), binding = structuredClone(repository.get(run.handle.runId).binding)
    const originalTask = outlineTask(f.owner.read(run.handle).plotOutline!)
    if (mode === 'zero-attempt') {
      await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'refused-before-reservation',
        task: { ...originalTask, maxTokens: 1 } as unknown as GenerationTask })).rejects.toThrow('GENERATION_SEMANTIC_TASK_INVALID')
    } else await f.owner.execute({ handle: run.handle, invocationNonce: 'unknown', task: originalTask })
    const context = f.owner.readContext(run.handle), originalRoot = f.db.prepare('SELECT * FROM generation_roots').all()
    const originalAttempts = f.db.prepare('SELECT * FROM generation_attempts').all()
    expect(originalAttempts).toHaveLength(mode === 'zero-attempt' ? 0 : 1)
    const payload: ProjectCoreSynopsisCommitRequest = {
      synopsis: renderPlotOutlineSynopsis(outlineEntry(1), 1, context.plotOutline!.sourceExpected), expected: context.plotOutline!.sourceExpected,
      authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch, operationId: `author-${mode}`, committedRange: { from: 1, to: 1 } },
    }
    const saved = f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(payload)).immediate()
    expect(saved).toMatchObject({ kind: 'author-edit', remainingRange: { from: 2, to: 3 }, idempotent: false })
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe(payload.synopsis)
    expect(repository.get(run.handle.runId).binding).toEqual(binding)
    const stored = JSON.parse(f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(run.handle.runId) as string)
    expect(Object.keys(stored).sort()).toEqual([...Object.keys(binding), '$runEffects'].sort())
    expect(stored.$runEffects).toEqual({ plotOutlineAuthorEdit: saved })
    expect(f.owner.read(run.handle).nonReplayable).toBe(true)
    expect(f.owner.readContext(run.handle).plotOutlineRecovery).toMatchObject({ draft: payload.synopsis, saved, writeState: { kind: 'blocked', reason: 'author-saved' } })
    await expect(f.owner.resume(run.handle)).rejects.toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'late', task: originalTask })).rejects.toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    expect(() => repository.resume(run.handle.runId, binding)).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    expect(() => repository.replaceUnstartedBinding(run.handle.runId, binding, binding)).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    expect(() => repository.reserve(run.handle.runId, 'late', textHash('late'), 100, 10)).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    expect(() => f.owner.assertSynopsisCommit(run.handle, payload.synopsis, payload.expected)).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    expect(() => f.owner.composeVisible(run.handle, [], textHash(''), PLOT_OUTLINE_PROTOCOL)).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    expect(() => f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit({ ...payload, synopsis: payload.synopsis.replace('证词', '新证词') })).immediate())
      .toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_RECEIPT_CONFLICT')
    expect(f.db.prepare('SELECT * FROM generation_roots').all()).toEqual(originalRoot)
    expect(f.db.prepare('SELECT * FROM generation_attempts').all()).toEqual(originalAttempts)
    const reopened = f.reopen(), fresh = reopened.readContext(run.handle).plotOutlineRecovery!
    expect(fresh.sourceHandle).toEqual(run.handle)
    expect(fresh.leaseEpoch).not.toBe(run.handle.epoch)
    const repeated = { ...payload, authorRecovery: { ...payload.authorRecovery!, leaseEpoch: fresh.leaseEpoch } }
    expect(f.db.transaction(() => reopened.commitPlotOutlineAuthorEdit(repeated)).immediate()).toEqual({ ...saved, idempotent: true })
    expect(f.db.prepare('SELECT * FROM generation_roots').all()).toEqual(originalRoot)
    expect(f.db.prepare('SELECT * FROM generation_attempts').all()).toEqual(originalAttempts)
    f.db.prepare("UPDATE project_core SET synopsis='第三方新正文' WHERE id='main'").run()
    expect(() => f.db.transaction(() => reopened.commitPlotOutlineAuthorEdit(repeated)).immediate()).toThrow('GENERATION_SOURCE_CHANGED')
    expect(dispatch).toHaveBeenCalledTimes(mode === 'zero-attempt' ? 0 : 1)
  })

  it('keeps author recovery read-only while a physical request is in flight and preserves changed sources', async () => {
    let finish!: () => void
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => {
      await new Promise<void>(resolve => { finish = resolve })
      return { finishReason: null, usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 1))
    const work = f.owner.execute({ handle: run.handle, invocationNonce: 'pending', task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1))
    const context = f.owner.readContext(run.handle)
    const payload: ProjectCoreSynopsisCommitRequest = { synopsis: renderPlotOutlineSynopsis(outlineEntry(1), 1, context.plotOutline!.sourceExpected),
      expected: context.plotOutline!.sourceExpected, authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch,
        operationId: 'author-pending', committedRange: { from: 1, to: 1 } } }
    expect(context.plotOutlineRecovery!.writeState).toEqual({ kind: 'blocked', reason: 'in-flight' })
    expect(() => f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(payload)).immediate()).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_IN_FLIGHT')
    finish(); await work
    f.db.exec("UPDATE project_core SET premise='作者已修改前提' WHERE id='main'")
    expect(f.owner.readContext(run.handle).plotOutlineRecovery!.writeState).toEqual({ kind: 'blocked', reason: 'source-changed' })
    expect(() => f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(payload)).immediate()).toThrow('GENERATION_SOURCE_CHANGED')
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe('')
  })

  it('rolls back the formal author CAS if the same-transaction receipt cannot persist', () => {
    const f = fixture(), run = f.owner.begin(outlineSelection(f, 1)), context = f.owner.readContext(run.handle)
    const payload: ProjectCoreSynopsisCommitRequest = { synopsis: renderPlotOutlineSynopsis(outlineEntry(1), 1, context.plotOutline!.sourceExpected),
      expected: context.plotOutline!.sourceExpected, authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch,
        operationId: 'author-storage-failure', committedRange: { from: 1, to: 1 } } }
    const record = vi.spyOn(GenerationRunRepository.prototype, 'recordPlotOutlineAuthorEdit').mockImplementationOnce(() => { throw new Error('TEST_RECEIPT_STORAGE_FAILED') })
    try {
      expect(() => f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(payload)).immediate()).toThrow('TEST_RECEIPT_STORAGE_FAILED')
      expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe('')
      expect(new GenerationRunRepository(() => f.db).readPlotOutlineAuthorEdit(run.handle.runId)).toBeNull()
    } finally { record.mockRestore() }
  })

  it('stops after two actual LENGTH outcomes without another physical request', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => ({ finishReason: 'length', usage: null }))
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 1))
    for (const invocationNonce of ['normal', 'compact']) {
      await f.owner.execute({ handle: run.handle, invocationNonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    }
    expect(f.owner.read(run.handle).plotOutline!.cursor).toEqual({ kind: 'stopped', chapterNumber: 1, reason: 'attempts-exhausted' })
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(new GenerationRunRepository(() => f.db).budget(run.handle.rootActionId).attempts).toHaveLength(2)
  })

  it.each(['normal', 'compact'] as const)('accepts a complete long %s STOP without losing its final fact', async accepted => {
    const text = `## 第1章：完整长章\n${'原事实。'.repeat(400)}尾部硬事实：归还钥匙。`
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      if (accepted === 'compact' && dispatch.mock.calls.length === 1) return { finishReason: 'length', usage: null }
      options.onVisible({ kind: 'delta', text })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 1))
    for (let index = 0; index < (accepted === 'normal' ? 1 : 2); index++)
      await f.owner.execute({ handle: run.handle, invocationNonce: `long-${index}`, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    expect(f.owner.read(run.handle).plotOutline!.cursor).toMatchObject({ kind: 'accept', text })
    acceptOutline(f.owner, run.handle)
    expect(f.owner.readVisibleComposition(run.handle)!.text).toBe(text)
    expect(synopsisForDraftChapter(renderPlotOutlineSynopsis(text, 1, f.owner.read(run.handle).plotOutline!.sourceExpected), 1)).toContain('尾部硬事实：归还钥匙。')
    expect(dispatch).toHaveBeenCalledTimes(accepted === 'normal' ? 1 : 2)
  })

  it('reopens after normal LENGTH, accepts one compact chapter and preserves its original target', async () => {
    const requests: GenerationTask[] = []
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      requests.push((request as { task: GenerationTask }).task)
      options.onVisible({ kind: 'delta', text: outlineEntry(1) })
      return { finishReason: requests.length === 1 ? 'length' : 'stop', usage: null }
    })
    const f = fixture(dispatch), selection = outlineSelection(f, 1)
    selection.authorInputs!.push({ id: 'planning:target-units', text: '777' })
    const run = f.owner.begin(selection)
    await f.owner.execute({ handle: run.handle, invocationNonce: 'normal', task: outlineTask(run.plotOutline!) })
    const owner = f.reopen(), resumed = await owner.resume(run.handle)
    await owner.execute({ handle: resumed.handle, invocationNonce: 'compact', task: outlineTask(resumed.plotOutline!) })
    acceptOutline(owner, resumed.handle)
    expect(owner.readVisibleComposition(resumed.handle)!.text).toBe(outlineEntry(1))
    expect(owner.readContext(resumed.handle).plotOutline!.targetUnits).toBe(777)
    expect(requests.every(item => item.messages.some(message => message.role === 'system' && message.content.includes('777')))).toBe(true)
    expect(requests.map(item => item.purpose)).toEqual(['plot-outline:chapter:1:normal', 'plot-outline:chapter:1:compact'])
  })

  it.each(['normal', 'compact'] as const)('keeps an unknown %s candidate and does not automatically resend it', async unknownKind => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      const kind = (request as { task: GenerationTask }).task.purpose.split(':').at(-1)
      options.onVisible({ kind: 'delta', text: outlineEntry(1) })
      return { finishReason: kind === unknownKind ? null : 'length', usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 1))
    let last = outlineTask(run.plotOutline!)
    for (let index = 0; index < (unknownKind === 'normal' ? 1 : 2); index++) {
      last = outlineTask(f.owner.read(run.handle).plotOutline!)
      await f.owner.execute({ handle: run.handle, invocationNonce: last.purpose, task: last })
    }
    const before = new GenerationRunRepository(() => f.db).budget(run.handle.rootActionId)
    const owner = f.reopen(), resumed = await owner.resume(run.handle)
    expect(resumed.plotOutline!.cursor).toEqual({ kind: 'stopped', chapterNumber: 1, reason: 'unknown-completion' })
    await expect(owner.execute({ handle: resumed.handle, invocationNonce: 'never-replay', task: last })).rejects.toThrow('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR')
    expect(new GenerationRunRepository(() => f.db).budget(run.handle.rootActionId).attempts).toEqual(before.attempts)
    expect(owner.readContext(resumed.handle).plotOutlineRecovery).toMatchObject({ rejectedReply: outlineEntry(1), draft: expect.not.stringContaining('线索1') })
    expect(dispatch).toHaveBeenCalledTimes(before.attempts.length)
  })

  it.each(['text', 'revision', 'run'] as const)('rejects changed whole-chapter artifact %s before composition', async changed => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: outlineEntry(1) }); return { finishReason: 'stop', usage: null } })
    const run = f.owner.begin(outlineSelection(f, 1))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'normal', task: outlineTask(run.plotOutline!) })
    const cursor = f.owner.read(run.handle).plotOutline!.cursor
    if (cursor.kind !== 'accept') throw new Error('TEST_EXPECTED_OUTLINE_ACCEPT')
    const ids = cursor.artifactIds
    if (changed === 'text') f.db.prepare("UPDATE generation_artifacts SET artifact_json=json_set(artifact_json,'$.text','changed') WHERE artifact_id=?").run(ids[0])
    if (changed === 'revision') f.db.prepare('UPDATE generation_artifacts SET revision=revision+1 WHERE artifact_id=?').run(ids[0])
    if (changed === 'run') { const foreign = f.owner.begin({ ...f.begin, uiActionNonce: 'foreign' }); f.db.prepare('UPDATE generation_artifacts SET run_id=? WHERE artifact_id=?').run(foreign.handle.runId, ids[0]) }
    expect(() => f.owner.composeVisible(run.handle, ids, textHash(cursor.text), PLOT_OUTLINE_PROTOCOL)).toThrow(/ARTIFACT_INTEGRITY_FAILED|GENERATION_COMPOSITION_SOURCE_INVALID|GENERATION_PLOT_OUTLINE_ENTRY_INVALID/u)
  })

  it.each([10, 50])('accepts exactly %i chapters through persisted artifacts across reopen including the old 32 artifact boundary', async chapters => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      const purpose = (request as { task: GenerationTask }).task.purpose
      const chapter = Number(purpose.split(':')[2])
      options.onVisible({ kind: 'delta', text: outlineEntry(chapter) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    f.db.prepare('UPDATE project_core SET total_chapters=?').run(chapters)
    let owner = f.owner, run = await frozenAggregateRun(f, outlineSelection(f, chapters))
    const rootId = run.handle.rootActionId
    for (let chapter = 1; chapter <= chapters; chapter++) {
      const request = { handle: run.handle, invocationNonce: `normal-${chapter}`, task: outlineTask(owner.read(run.handle).plotOutline!) }
      const first = await owner.execute(request)
      expect(first.run.plotOutline!.cursor).toMatchObject({ kind: 'accept', chapterNumber: chapter })
      if (chapter === Math.min(chapters, 33)) {
        owner = f.reopen(); run = await owner.resume(run.handle)
        expect(owner.read(run.handle).plotOutline!.cursor).toMatchObject({ kind: 'accept', chapterNumber: chapter })
        expect((await owner.execute({ ...request, handle: run.handle })).outcome.content).toBe(outlineEntry(chapter))
      }
      acceptOutline(owner, run.handle)
    }
    owner = f.reopen(); run = await owner.resume(run.handle)
    const progress = owner.readContext(run.handle).plotOutline!
    expect(progress.cursor).toEqual({ kind: 'complete' })
    expect(progress.composition!.artifactIds).toHaveLength(chapters)
    expect(progress.composition!.text).toBe(Array.from({ length: chapters }, (_, index) => outlineEntry(index + 1)).join('\n\n'))
    const formal = renderPlotOutlineSynopsis(progress.composition!.text, chapters, progress.sourceExpected)
    for (let chapter = 1; chapter <= chapters; chapter++) {
      const selected = synopsisForDraftChapter(formal, chapter)
      expect(selected).toContain(outlineEntry(chapter))
      expect(selected.match(/^## 第\d+章/gmu)).toHaveLength(1)
    }
    expect(run.handle.rootActionId).toBe(rootId)
    expect(dispatch).toHaveBeenCalledTimes(chapters)
    const budget = new GenerationRunRepository(() => f.db).budget(rootId)
    expect(budget.attempts.every(attempt => attempt.status === 'unknown' && attempt.reservedTokens > 0)).toBe(true)
    expect(run.ledger!.tokenLiability).toBe(budget.attempts.reduce((sum, attempt) => sum + attempt.reservedTokens, 0))
    await expect(owner.execute({ handle: run.handle, invocationNonce: 'extra', task: { ...task, purpose: plotOutlinePurpose(chapters + 1, 'normal') } })).rejects.toThrow('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR')
  }, 120_000)

  it.each([
    { name: 'empty LENGTH', text: '', finishReason: 'length' },
    { name: 'long STOP', text: `第1章：题\n${'字'.repeat(1201)}`, finishReason: 'stop' },
    { name: 'mixed chapters', text: '第1章：题\n第一章正文。\nChapter 2: Extra\n额外正文。', finishReason: 'stop' },
    { name: 'chapter group', text: '第1–2章：组\n合并正文。', finishReason: 'stop' },
  ])('allows exactly one compact after $name and preserves the failed candidate', async failure => {
    let count = 0
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      const first = ++count === 1
      if (first ? failure.text : true) options.onVisible({ kind: 'delta', text: first ? failure.text : outlineEntry(1) })
      return { finishReason: first ? failure.finishReason : 'stop', usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 1))
    const normal = outlineTask(run.plotOutline!)
    await f.owner.execute({ handle: run.handle, invocationNonce: 'normal', task: normal })
    const failed = f.owner.read(run.handle)
    const rowsBefore = f.db.prepare('SELECT * FROM generation_attempts ORDER BY rowid').all()
    expect(failed.plotOutline!.cursor).toEqual({ kind: 'request', chapterNumber: 1, attempt: 'compact' })
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'new-normal', task: normal })).rejects.toThrow('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR')
    const owner = f.reopen(), resumed = await owner.resume(run.handle)
    const compact = outlineTask(resumed.plotOutline!)
    const result = await owner.execute({ handle: resumed.handle, invocationNonce: 'compact', task: compact })
    expect(result.run.plotOutline!.cursor.kind).toBe('accept')
    expect(compact.messages[0].content).not.toContain(failure.text || 'candidate-must-not-be-included')
    acceptOutline(owner, resumed.handle)
    expect(owner.readVisibleComposition(resumed.handle)?.text).toBe(outlineEntry(1))
    expect(f.db.prepare('SELECT * FROM generation_attempts ORDER BY rowid LIMIT 1').all()).toEqual(rowsBefore)
    expect(new GenerationRunRepository(() => f.db).budget(run.handle.rootActionId).attempts).toHaveLength(2)
    await expect(owner.execute({ handle: resumed.handle, invocationNonce: 'another-compact', task: compact })).rejects.toThrow('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR')
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('refuses concurrent nonces and preserves a dispatched compact as unknown after actual close/reopen', async () => {
    let started!: () => void
    const dispatched = new Promise<void>(resolve => { started = resolve })
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      if (dispatch.mock.calls.length === 1) return { finishReason: 'length', usage: null }
      options.onVisible({ kind: 'delta', text: '第1章：尚未确定\n片段' })
      started()
      return new Promise(() => {})
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 1))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'normal', task: outlineTask(run.plotOutline!) })
    const compact = outlineTask(f.owner.read(run.handle).plotOutline!)
    const request = { handle: run.handle, invocationNonce: 'compact', task: compact }
    const pending = f.owner.execute(request).catch(error => error)
    const sameNonce = f.owner.execute(request).catch(error => error)
    await dispatched
    await expect(f.owner.execute({ ...request, invocationNonce: 'concurrent-compact' })).rejects.toThrow('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR')
    const owner = f.reopen()
    await Promise.all([pending, sameNonce])
    const restored = await owner.resume(run.handle)
    expect(restored.plotOutline!.cursor).toEqual({ kind: 'stopped', chapterNumber: 1, reason: 'unknown-completion' })
    expect(restored.ledger!.physicalRequests).toBe(2)
    expect(restored.ledger!.tokenLiability).toBeGreaterThan(0)
    await expect(owner.execute({ ...request, handle: restored.handle, invocationNonce: 'post-restart' })).rejects.toThrow('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR')
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('rejects wrong chapter, prefix substitution, forged origin and a second child before dispatch', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>()
    const f = fixture(dispatch), selection = outlineSelection(f, 2), run = f.owner.begin(selection)
    const correct = outlineTask(run.plotOutline!)
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'wrong-chapter', task: { ...correct, purpose: plotOutlinePurpose(2, 'normal') } })).rejects.toThrow('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR')
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'wrong-prefix', task: { ...correct, messages: [{ role: 'user', content: '替换前缀' }] } })).rejects.toThrow('GENERATION_DISPATCH_PLOT_OUTLINE_CURSOR')
    expect(() => f.owner.begin({ ...selection, uiActionNonce: 'second-child', parentRootActionId: run.handle.rootActionId })).toThrow('GENERATION_PLOT_OUTLINE_RECOVERY_REQUIRED')
    expect(() => f.owner.begin({ ...selection, uiActionNonce: 'forged', plotOutlineSource: { version: 1, core: {} } } as BeginGenerationRequest)).toThrow()
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()).toBe(1)
    expect(dispatch).not.toHaveBeenCalled()
  })
})

describe('explicit planning recovery with real SQLite', () => {
  const blueprint = (chapterNumber: number, keyEvents = '作者补齐了完整行动、冲突与结果。') => ({ chapterNumber, title: `完整第${chapterNumber}章`, role: '转折',
    purpose: '确认线索', keyEvents, characters: ['林岚'], relationshipHints: [], newCharacterCandidates: [], suspenseHook: '下一步核验证据。', userGuidance: '', notes: '', notesUpdatedAt: '' })
  const directorySelection = (f: ReturnType<typeof fixture>, from = 1, to = 3): BeginGenerationRequest => ({
    operation: 'chapter-blueprint-directory', uiActionNonce: 'blueprint-action', modelId: f.model.id,
    selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3],
    promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data', authorInputs: [
      { id: 'planning:target-units', text: '700' }, { id: 'directory:pacing-guidance', text: '先核实证据。' },
      { id: 'directory:author-config', text: '{"totalChapters":3}' },
      { id: 'directory:requested-range', text: JSON.stringify({ mode: from === 1 ? 'full' : 'append', startChapter: from, endChapter: to }) },
    ],
  })
  it('continues a zero-prefix double LENGTH only as one explicit new action and permanently closes old writes', async () => {
    const raw = '## 第1章：未完成\n候选原文还未写完'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: raw }); return { finishReason: 'length', usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 3))
    for (const nonce of ['normal', 'compact']) await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    const attempts = f.db.prepare('SELECT * FROM generation_attempts').all()
    expect(f.owner.readContext(run.handle)).toMatchObject({ plotOutlineRecovery: { rejectedReply: raw }, planningContinuation: { state: 'ready', remainingRange: { from: 1, to: 3 }, targetUnits: 600 } })
    expect(f.owner.readContext(run.handle).plotOutlineRecovery!.draft).not.toContain('候选原文还未写完')
    const nextInput = { ...outlineSelection(f, 3), uiActionNonce: 'explicit-next' }
    const next = f.owner.restart(run.handle, nextInput)
    expect(next.handle.rootActionId).not.toBe(run.handle.rootActionId)
    expect(f.owner.restart(run.handle, { ...nextInput, uiActionNonce: 'same-confirmation-again' }).handle).toEqual(next.handle)
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(2)
    expect(f.db.prepare('SELECT * FROM generation_attempts').all()).toEqual(attempts)
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe('')
    expect(dispatch).toHaveBeenCalledTimes(2)
    await expect(f.owner.resume(run.handle)).rejects.toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'late', task: { ...task, purpose: 'plot-outline:chapter:1:normal' } })).rejects.toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    const repository = new GenerationRunRepository(() => f.db), binding = repository.get(run.handle.runId).binding
    expect(() => repository.replaceUnstartedBinding(run.handle.runId, binding, binding)).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    expect(() => repository.reserve(run.handle.runId, 'late', textHash('late'), 100, 10)).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    const owner = f.reopen()
    expect(owner.readContext(run.handle).planningContinuation).toMatchObject({ state: 'continued', nextHandle: next.handle })
    expect(owner.restart(run.handle, nextInput).handle).toEqual(next.handle)
  })
  it('ADR-0030 续写出的下一次生成被封存：原运行照常可读、仍算已续写，再续写被拒绝，列举照常', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: '## 第1章：未完成\n候选原文还未写完' }); return { finishReason: 'length', usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 3))
    for (const nonce of ['normal', 'compact']) await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    const nextInput = { ...outlineSelection(f, 3), uiActionNonce: 'explicit-next' }
    const next = f.owner.restart(run.handle, nextInput)
    f.owner.suspendForProjectClose()
    damageLedger(f.db, 'binding_json', next.handle)
    const owner = f.reopen({ crashed: true })
    expect(owner.read(run.handle).nonReplayable).toBe(true)
    expect(owner.readContext(run.handle).planningContinuation).toMatchObject({ state: 'continued', nextHandle: { runId: next.handle.runId } })
    expect(() => owner.restart(run.handle, nextInput)).toThrow('GENERATION_LEDGER_UNREADABLE')
    expect(await failingLedgerCalls([['list()', () => owner.list(['generate-plot-outline'])], ['listRecovery()', () => owner.listRecovery()],
      ['findBlueprintRecovery()', () => owner.findBlueprintRecovery()]])).toEqual([])
    expect(owner.list(['generate-plot-outline']).map(item => item.handle.runId)).toEqual([run.handle.runId])
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
  it('第 1–5 章任务停在第 3 章：恢复稿正文只有第 1、2 章，第 3 章的回复单独给出；原样保存后能续第 3–5 章', async () => {
    const rejected = '# 全书情节大纲\n\n## 第一阶段：建置（第1–24章）\n林岚抵达旧港。'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      const chapter = Number((request as { task: GenerationTask }).task.purpose.split(':')[2])
      options.onVisible({ kind: 'delta', text: chapter === 3 ? rejected : outlineEntry(chapter) }); return { finishReason: chapter === 3 ? 'length' : 'stop', usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 5))
    for (const nonce of ['one', 'two']) { await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) }); acceptOutline(f.owner, run.handle) }
    for (const nonce of ['normal-three', 'compact-three']) await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    const context = f.owner.readContext(run.handle), outline = context.plotOutline!, recovery = context.plotOutlineRecovery!
    expect(outline.cursor).toEqual({ kind: 'stopped', chapterNumber: 3, reason: 'attempts-exhausted' })
    expect(recovery.completeChapters).toEqual([1, 2])
    expect(recovery.draft).toBe(renderPlotOutlineRange([1, 2].map(outlineEntry).join('\n\n'), { from: 1, to: 2 }, outline.sourceExpected))
    expect(recovery.draft).not.toContain('全书情节大纲')
    expect(recovery.rejectedReply).toBe(rejected)
    expect(context.planningContinuation).toMatchObject({ state: 'save-prefix', remainingRange: { from: 3, to: 5 } })
    expect(context.planningDraft?.standing).toBe('open')

    const payload: ProjectCoreSynopsisCommitRequest = { synopsis: recovery.draft, expected: outline.sourceExpected,
      authorRecovery: { sourceHandle: run.handle, leaseEpoch: recovery.leaseEpoch, operationId: 'as-opened', committedRange: { from: 1, to: 2 } } }
    f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(payload)).immediate()
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe(recovery.draft)
    const next = f.owner.restart(run.handle, { ...outlineSelection(f, 5, 3), uiActionNonce: 'continue-missing' })
    expect(next.plotOutline?.range).toEqual({ from: 3, to: 5 })
  })
  it('重写的范围里有旧的合并条目「第4–5章」、生成停在组内第 5 章：恢复稿照常读出，不把组拆开；补完第 5 章能保存，只存到第 4 章会被拒', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      const chapter = Number((request as { task: GenerationTask }).task.purpose.split(':')[2])
      options.onVisible({ kind: 'delta', text: outlineEntry(chapter) }); return { finishReason: chapter === 5 ? 'length' : 'stop', usage: null }
    })
    const f = fixture(dispatch), expected = { totalChapters: 7, writingLanguage: 'zh-CN' as const }
    const grouped = [outlineEntry(1), outlineEntry(2), outlineEntry(3), '## 第4–5章：旧的合并条目\n旧事。', outlineEntry(6), outlineEntry(7)].join('\n\n')
    f.db.prepare('UPDATE project_core SET synopsis=?,total_chapters=7').run(renderPlotOutlineSynopsis(grouped, 7, expected))
    const run = f.owner.begin(outlineSelection(f, 7, 3))
    for (const nonce of ['three', 'four']) { await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) }); acceptOutline(f.owner, run.handle) }
    for (const nonce of ['normal-five', 'compact-five']) await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) })

    const context = f.owner.readContext(run.handle), outline = context.plotOutline!, recovery = context.plotOutlineRecovery!
    expect(recovery.completeChapters).toEqual([3, 4])
    expect(recovery.rejectedReply).toBe(outlineEntry(5).trim())
    expect(recovery.draft).toBe(renderPlotOutlineRange([3, 4].map(outlineEntry).join('\n\n') + '\n\n## 第5章：', { from: 3, to: 5 }, outline.sourceExpected))
    expect(recovery.draft).not.toContain('旧的合并条目')
    const save = (synopsis: string, to: number, operationId: string) => () => f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit({ synopsis, expected: outline.sourceExpected,
      authorRecovery: { sourceHandle: run.handle, leaseEpoch: recovery.leaseEpoch, operationId, committedRange: { from: 3, to } } })).immediate()
    expect(save(renderPlotOutlineRange([3, 4].map(outlineEntry).join('\n\n'), { from: 3, to: 5 }, outline.sourceExpected), 4, 'split-group')).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_EDIT_INVALID')
    const completed = recovery.draft.replace('## 第5章：', outlineEntry(5).trim())
    save(completed, 5, 'completed-group')()
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe(completed)
  })
  it('saves the accepted outline prefix without cost and authorizes only the remaining chapters', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      const chapter = Number((request as { task: GenerationTask }).task.purpose.split(':')[2])
      options.onVisible({ kind: 'delta', text: outlineEntry(chapter) }); return { finishReason: chapter === 1 ? 'stop' : 'length', usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 3))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'one', task: outlineTask(run.plotOutline!) }); acceptOutline(f.owner, run.handle)
    for (const nonce of ['normal-two', 'compact-two']) await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    expect(f.owner.readContext(run.handle).planningContinuation?.state).toBe('save-prefix')
    expect(() => f.owner.restart(run.handle, { ...outlineSelection(f, 3), uiActionNonce: 'not-yet' })).toThrow('GENERATION_PLANNING_CONTINUATION_SAVE_PREFIX')
    const context = f.owner.readContext(run.handle), outline = context.plotOutline!
    const payload: ProjectCoreSynopsisCommitRequest = { synopsis: renderPlotOutlineRange(outlineEntry(1), { from: 1, to: 1 }, outline.sourceExpected), expected: outline.sourceExpected,
      authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch, operationId: 'author-prefix', committedRange: { from: 1, to: 1 } } }
    f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(payload)).immediate()
    const remaining = { ...outlineSelection(f, 3, 2), uiActionNonce: 'only-missing' }
    expect(() => f.owner.restart(run.handle, { ...remaining, ...outlineSelection(f, 3), uiActionNonce: 'wrong-range' })).toThrow('GENERATION_PLANNING_CONTINUATION_RANGE_CHANGED')
    const next = f.owner.restart(run.handle, remaining)
    expect(next.plotOutline?.range).toEqual({ from: 2, to: 3 })
    expect(next.plotOutline?.confirmedPrefix).toBe(outlineEntry(1))
    expect(dispatch).toHaveBeenCalledTimes(3)
  })
  it('#1140：AI 写完第 1–3 章后作者在说明后手写第 4–5 章，主进程从第 6 章开跑，写回保留手写章并只留一条新说明', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: outlineEntry(Number((request as { task: GenerationTask }).task.purpose.split(':')[2])) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch), expected = { totalChapters: 8, writingLanguage: 'zh-CN' as const }
    const generated = [1, 2, 3].map(outlineEntry).join('\n\n')
    const authored = '## 第4章：作者手写\n作者自己写的第4章。\n\n## 第5章：作者手写\n作者自己写的第5章。'
    f.db.prepare('UPDATE project_core SET synopsis=?,total_chapters=8').run(`${renderPlotOutlineSynopsis(generated, 3, expected)}\n\n${authored}`)
    const run = f.owner.begin({ ...outlineSelection(f, 7, 6), authorInputs: [{ id: 'architecture:author-config', text: JSON.stringify({ totalChapters: 8 }) },
      { id: 'architecture:planning-intent', text: JSON.stringify({ version: 'architecture-action-v1', priorSteps: [], synopsisRange: { from: 6, to: 7 } }) }] })
    expect(run.plotOutline?.confirmedPrefix).toBe(`${generated}\n\n${authored}`)
    for (const nonce of ['six', 'seven']) { await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: outlineTask(f.owner.read(run.handle).plotOutline!) }); acceptOutline(f.owner, run.handle) }
    const outline = f.owner.readContext(run.handle).plotOutline!
    expect(outline.cursor).toEqual({ kind: 'complete' })
    const synopsis = renderPlotOutlineRange(outline.composition!.text, outline.range, outline.sourceExpected)
    expect(synopsis).toBe(renderPlotOutlineSynopsis(`${generated}\n\n${authored}\n\n${[6, 7].map(outlineEntry).join('\n\n')}`, 7, expected))
    f.db.transaction(() => f.owner.assertSynopsisCommit(run.handle, synopsis, outline.sourceExpected)
      || ProjectCoreRepository.commitSynopsis({ synopsis, expected: outline.sourceExpected, generationRunHandle: run.handle }, f.db)).immediate()
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe(synopsis)
  })
  it.each([
    ['第二次写干净', false],
    ['两次都抄了说明', true],
  ] as const)('#1164：模型在章末抄写分批说明整行时不接受、走 compact 重试（%s）', async (_, copiesTwice) => {
    const note = '> 本大纲已覆盖至第 1 章（全书 2 章），其余章节将在后续批次继续生成。'
    const copied = `${outlineEntry(1)}\n\n${note}`, copiedAgain = `## 第1章：线索1\n林岚改写了第1份证词。\n\n${note}`
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      const compact = (request as { task: GenerationTask }).task.purpose.endsWith(':compact')
      options.onVisible({ kind: 'delta', text: !compact ? copied : copiesTwice ? copiedAgain : outlineEntry(1) }); return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 2))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'normal', task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    expect(f.owner.read(run.handle).plotOutline!.cursor).toEqual({ kind: 'request', chapterNumber: 1, attempt: 'compact' })
    await f.owner.execute({ handle: run.handle, invocationNonce: 'compact', task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    const context = f.owner.readContext(run.handle)
    if (copiesTwice) {
      expect(context.plotOutline!.cursor).toEqual({ kind: 'stopped', chapterNumber: 1, reason: 'attempts-exhausted' })
      expect(context.plotOutlineRecovery!.rejectedReply).toBe(copiedAgain)
    } else {
      expect(context.plotOutline!.cursor).toMatchObject({ kind: 'accept', chapterNumber: 1, text: outlineEntry(1) })
    }
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe('')
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
  it('升级前以乱序大纲（1、5、2、3、4）开跑的第 3–5 章任务：列表与恢复照常读出，判为不能继续，派发、续接与保存都拒绝', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: outlineEntry(Number((request as { task: GenerationTask }).task.purpose.split(':')[2])) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch), expected = { totalChapters: 5, writingLanguage: 'zh-CN' as const }
    f.db.prepare('UPDATE project_core SET synopsis=?,total_chapters=5').run(renderPlotOutlineSynopsis([1, 2, 3, 4, 5].map(outlineEntry).join('\n\n'), 5, expected))
    const run = f.owner.begin(outlineSelection(f, 5, 3))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'three', task: outlineTask(run.plotOutline!) }); acceptOutline(f.owner, run.handle)
    const legacy = renderPlotOutlineSynopsis([1, 5, 2, 3, 4].map(outlineEntry).join('\n\n'), 5, expected)
    freezeLegacyOutline(f, run.handle.runId, legacy)
    const repository = new GenerationRunRepository(() => f.db)
    repository.pause(run.handle.rootActionId)

    expect(f.owner.read(run.handle).plotOutline?.cursor).toEqual({ kind: 'stopped', chapterNumber: 4, reason: 'source-invalid' })
    const context = f.owner.readContext(run.handle)
    expect(context.plotOutlineRecovery).toMatchObject({ draft: outlineEntry(3), writeState: { kind: 'blocked', reason: 'source-invalid' } })
    expect(context.planningContinuation?.state).toBe('source-invalid')
    expect(context.plotOutline?.confirmedPrefix).toBeNull()
    const paused = { root: repository.budget(run.handle.rootActionId).root, run: repository.get(run.handle.runId) }
    expect(paused.root.status).toBe('paused')
    await expect(f.owner.resume(run.handle)).rejects.toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    expect(repository.budget(run.handle.rootActionId).root).toEqual(paused.root)
    expect(repository.get(run.handle.runId)).toEqual(paused.run)
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'after-upgrade', task: { ...task, purpose: plotOutlinePurpose(4, 'normal') } }))
      .rejects.toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    expect(() => f.owner.restart(run.handle, { ...outlineSelection(f, 5, 4), uiActionNonce: 'continue-after-upgrade' })).toThrow('GENERATION_PLANNING_CONTINUATION_SOURCE_INVALID')
    const payload: ProjectCoreSynopsisCommitRequest = { synopsis: legacy, expected: context.plotOutline!.sourceExpected,
      authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch, operationId: 'save-after-upgrade', committedRange: { from: 3, to: 3 } } }
    expect(() => f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(payload)).immediate()).toThrow('GENERATION_PLOT_OUTLINE_PREFIX_INVALID')
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe(legacy)
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
  it('升级前以乱序大纲开跑、已存下作者编辑的任务：同一编辑的重试仍返回已保存，换一次新的写入仍拒绝', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: outlineEntry(Number((request as { task: GenerationTask }).task.purpose.split(':')[2])) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch), expected = { totalChapters: 5, writingLanguage: 'zh-CN' as const }
    f.db.prepare('UPDATE project_core SET synopsis=?,total_chapters=5').run(renderPlotOutlineSynopsis([1, 2, 3, 4, 5].map(outlineEntry).join('\n\n'), 5, expected))
    const run = f.owner.begin(outlineSelection(f, 5, 3))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'three', task: outlineTask(run.plotOutline!) }); acceptOutline(f.owner, run.handle)
    const legacy = renderPlotOutlineSynopsis([1, 5, 2, 3, 4].map(outlineEntry).join('\n\n'), 5, expected)
    freezeLegacyOutline(f, run.handle.runId, legacy)
    const repository = new GenerationRunRepository(() => f.db)
    const saved = legacy.replace('林岚确认第3份证词', '作者改写了第3份证词')
    f.db.transaction(() => {
      repository.recordPlotOutlineAuthorEdit(repository.plotOutlineAuthorEditReceipt(run.handle.runId, 'saved-before-upgrade', { from: 3, to: 3 }, textHash(saved)))
      f.db.prepare('UPDATE project_core SET synopsis=?').run(saved)
    }).immediate()

    const context = f.owner.readContext(run.handle)
    const edit = (operationId: string): ProjectCoreSynopsisCommitRequest => ({ synopsis: saved, expected: context.plotOutline!.sourceExpected,
      authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch, operationId, committedRange: { from: 3, to: 3 } } })
    expect(f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(edit('saved-before-upgrade'))).immediate())
      .toMatchObject({ operationId: 'saved-before-upgrade', committedRange: { from: 3, to: 3 }, idempotent: true })
    expect(() => f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(edit('another-after-upgrade'))).immediate()).toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_RECEIPT_CONFLICT')
    expect(ProjectCoreRepository.get(f.db)!.synopsis).toBe(saved)
  })
  it('rejects explicit continuation while in flight or after a source change without creating a replacement', async () => {
    let release!: () => void
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => {
      await new Promise<void>(resolve => { release = resolve }); return { finishReason: null, usage: null }
    })
    const f = fixture(dispatch), run = f.owner.begin(outlineSelection(f, 1))
    const work = f.owner.execute({ handle: run.handle, invocationNonce: 'pending', task: outlineTask(run.plotOutline!) })
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1))
    const next = { ...outlineSelection(f, 1), uiActionNonce: 'explicit-next' }
    expect(() => f.owner.restart(run.handle, next)).toThrow('GENERATION_PLANNING_CONTINUATION_IN_FLIGHT')
    release(); await work
    f.db.prepare("UPDATE project_core SET premise='作者新前提'").run()
    expect(() => f.owner.restart(run.handle, next)).toThrow('GENERATION_PLANNING_CONTINUATION_SOURCE_CHANGED')
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(1)
  })
  it('preserves the source tail byte for byte when an author repairs an earlier outline chapter', () => {
    const f = fixture(), original = '# 情节大纲\n\n## 第1章：原一\n原文一。\n\n## 第2章：原二\n原文二。\n\n## 第3章：保留\n尾部事实与空格。  \n'
    f.db.prepare('UPDATE project_core SET synopsis=?,total_chapters=3').run(original)
    const run = f.owner.begin(outlineSelection(f, 2)), context = f.owner.readContext(run.handle), range = { from: 1, to: 1 }
    const synopsis = renderPlotOutlineRange(outlineEntry(1), range, context.plotOutline!.sourceExpected)
    const payload: ProjectCoreSynopsisCommitRequest = { synopsis, expected: context.plotOutline!.sourceExpected,
      authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch, operationId: 'replace-prefix', committedRange: range } }
    f.db.transaction(() => f.owner.commitPlotOutlineAuthorEdit(payload)).immediate()
    expect(ProjectCoreRepository.get(f.db)!.synopsis.slice(synopsis.indexOf('## 第2章'))).toBe(original.slice(original.indexOf('## 第2章')))
  })
  it('allows a corrected zero-prefix blueprint candidate to be saved at no model cost, preserves other rows, and continues missing chapters', async () => {
    const raw = '{"blueprints":[{"chapterNumber":1,"title":"未完'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => { options.onVisible({ kind: 'delta', text: raw }); return { finishReason: 'length', usage: null } })
    const f = fixture(dispatch), run = f.owner.begin(directorySelection(f))
    BlueprintRepository.upsert(blueprint(8, '范围外作者原文。'))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'failed', task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    const context = f.owner.readContext(run.handle)
    expect(context.blueprintRecovery).toMatchObject({ draft: raw, editRange: { from: 1, to: 3 }, writeState: 'ready' })
    const before = f.db.prepare('SELECT * FROM generation_attempts').all(), outside = BlueprintRepository.getAll().find(item => item.chapterNumber === 8)
    const characters = Array.from({ length: 13 }, (_, index) => `角色${index}`)
    const repaired = { ...blueprint(1), title: '标题'.repeat(100), role: '角色作用'.repeat(100), purpose: '章节目的'.repeat(200),
      keyEvents: '完整叙述。'.repeat(280) + '尾部必须保留。', suspenseHook: '悬念'.repeat(200), characters,
      relationshipHints: characters.slice(1, 10).map(to => ({ from: characters[0], to, relation: '同行' })),
      newCharacterCandidates: characters.map(name => ({ name, role: 'supporting' as const })),
      userGuidance: '  作者指导保留原字节。\r\n', notes: '<think>作者备注中的原文标签</think>\n第二行。', notesUpdatedAt: '2026-10-04T13:00:00.000Z' }
    const request: BlueprintRangeCommitRequest = { mode: 'replace-range', operationId: 'author-blueprint', startChapter: 1, endChapter: 1,
      blueprints: parseTextBlueprintsStrict(JSON.stringify([repaired]), 1, 1, shown('zh-CN'), 'author'), authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.blueprintRecovery!.leaseEpoch } }
    const save = () => f.db.transaction(() => f.owner.commitBlueprintAuthorEdit(request)).immediate()
    const saved = save()
    expect(saved.authorEdit).toMatchObject({ committedRange: { from: 1, to: 1 }, remainingRange: { from: 2, to: 3 } })
    expect(save().idempotent).toBe(true)
    const { relationshipHints, newCharacterCandidates, ...rowFields } = repaired
    expect(BlueprintRepository.getAll().find(item => item.chapterNumber === 1)).toMatchObject(rowFields)
    expect(BlueprintRepository.getCommittedRangeOperation(request.operationId)?.snapshot[0]).toMatchObject(repaired)
    expect(BlueprintRepository.getCharacterSyncOperation(saved.characterSyncOperation.operationId)?.characterSyncInput[0]).toMatchObject({ relationshipHints, newCharacterCandidates })
    expect(BlueprintRepository.getAll().find(item => item.chapterNumber === 8)).toEqual(outside)
    expect(f.db.prepare('SELECT * FROM generation_attempts').all()).toEqual(before)
    expect(dispatch).toHaveBeenCalledTimes(1)
    await expect(f.owner.resume(run.handle)).rejects.toThrow('GENERATION_PLOT_OUTLINE_AUTHOR_SAVED')
    const replacement = f.owner.restart(run.handle, { ...directorySelection(f, 2), uiActionNonce: 'blueprint-missing' })
    expect(replacement.handle.rootActionId).not.toBe(run.handle.rootActionId)
    expect(f.owner.readContext(replacement.handle).planningContinuation).toMatchObject({ remainingRange: { from: 2, to: 3 }, targetUnits: 700 })
    expect(f.owner.readContext(run.handle).blueprintRecovery!.draft).toBe(raw)
  })
  it('蓝图页只向主进程要章节蓝图的恢复稿，其他生成运行不读也不返回（#536）', async () => {
    const raw = '{"blueprints":[{"chapterNumber":1,"title":"未完'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => { options.onVisible({ kind: 'delta', text: raw }); return { finishReason: 'length', usage: null } })
    const f = fixture(dispatch)
    expect(f.owner.findBlueprintRecovery()).toBeNull()
    const run = f.owner.begin(directorySelection(f))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'failed', task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    const draft = f.owner.begin({ ...f.begin, uiActionNonce: 'later-draft' })
    f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.sourceManifest.policy.version','unknown-policy') WHERE run_id=?").run(draft.handle.runId)
    expect(f.owner.findBlueprintRecovery()).toMatchObject({ handle: run.handle, operation: 'chapter-blueprint-directory', blueprintRecovery: { draft: raw, writeState: 'ready' } })
  })
  it('章节蓝图没出字就断网时，蓝图页和运行侧页都不列空稿（#1068）', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>().mockRejectedValue(new Error('network disconnected'))
    const f = fixture(dispatch), run = f.owner.begin(directorySelection(f))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'failed', task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    expect(f.owner.findBlueprintRecovery()).toBeNull()
    expect(f.owner.listRecovery().planning.map(item => item.handle.runId)).not.toContain(run.handle.runId)
  })
  it('章节蓝图出字后断网时，蓝图页仍能找回已收到的原文（#1068）', async () => {
    const raw = '{"blueprints":[{"chapterNumber":1,"title":"未完'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: raw })
      throw new Error('network disconnected')
    })
    const f = fixture(dispatch), run = f.owner.begin(directorySelection(f))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'failed', task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    expect(f.owner.findBlueprintRecovery()).toMatchObject({ handle: run.handle, blueprintRecovery: { draft: raw } })
  })
  it.each([
    { selected: [1, 2, 3], caught: true },
    { selected: [1, 2], caught: false },
  ])('生成第 1–2 章时第 3 章算进来源（$selected），作者中途改了第 3 章的起点，提交时报来源已变：$caught', ({ selected, caught }) => {
    const f = fixture(vi.fn())
    BlueprintRepository.upsert({ ...blueprint(3), startState: '作者：第3章从渡口开场' }, f.db)
    const run = f.owner.begin({ ...directorySelection(f, 1, 2), selectedBlueprintChapterNumbers: selected })
    BlueprintRepository.upsert({ ...blueprint(3), startState: '作者改成：第3章从城门开场' }, f.db)
    const commit = () => f.db.transaction(() => BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'neighbour', startChapter: 1, endChapter: 2,
      blueprints: [blueprint(1), blueprint(2)] }, () => f.owner.assertSourcesCurrent(run.handle, { startChapter: 1, endChapter: 2 }))).immediate()
    if (caught) expect(commit).toThrow('GENERATION_SOURCE_CHANGED')
    else expect(commit).not.toThrow()
  })
  it('最后一批没出字但第一章已提交时，蓝图页和运行侧页仍可续写剩余章节（#1068）', async () => {
    const first = blueprint(1)
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>()
      .mockImplementationOnce(async (_request, options) => { options.onVisible({ kind: 'delta', text: JSON.stringify([first]) }); return { finishReason: 'stop', usage: null } })
      .mockRejectedValueOnce(new Error('network disconnected'))
    const f = fixture(dispatch), run = f.owner.begin(directorySelection(f))
    const execute = (invocationNonce: string) => f.owner.execute({ handle: run.handle, invocationNonce,
      task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    await execute('complete-prefix')
    await execute('empty-next')
    const range = { startChapter: 1, endChapter: 3 }
    f.db.transaction(() => {
      const receipt = BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'valid-prefix', startChapter: 1, endChapter: 1,
        blueprints: [first] }, () => f.owner.assertSourcesCurrent(run.handle, range))
      f.owner.recordDirectoryCommit(run.handle, range, receipt)
    }).immediate()
    expect(f.owner.findBlueprintRecovery()).toMatchObject({ handle: run.handle, blueprintRecovery: { draft: '' },
      planningContinuation: { remainingRange: { from: 2, to: 3 } } })
    expect(f.owner.listRecovery().planning.map(item => item.handle.runId)).toContain(run.handle.runId)
  })
  it('作者把恢复稿整段保存完以后，蓝图页与运行侧页都不再给这份恢复稿（#536）', async () => {
    const raw = '{"blueprints":[{"chapterNumber":1,"title":"未完'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => { options.onVisible({ kind: 'delta', text: raw }); return { finishReason: 'length', usage: null } })
    const f = fixture(dispatch), run = f.owner.begin(directorySelection(f))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'failed', task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    const context = f.owner.readContext(run.handle)
    f.db.transaction(() => f.owner.commitBlueprintAuthorEdit({ mode: 'replace-range', operationId: 'author-whole-range', startChapter: 1, endChapter: 3,
      blueprints: parseTextBlueprintsStrict(JSON.stringify([blueprint(1), blueprint(2), blueprint(3)]), 1, 3, shown('zh-CN'), 'author'),
      authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.blueprintRecovery!.leaseEpoch } })).immediate()
    expect(f.owner.readContext(run.handle)).toMatchObject({ planningContinuation: { state: 'complete' }, blueprintRecovery: { writeState: 'author-saved' } })
    expect(f.owner.listRecovery().planning).toEqual([])
    expect(f.owner.findBlueprintRecovery()).toBeNull()
  })
  it.each([['蓝图', 'blueprint'], ['大纲', 'plot-outline']] as const)('作者保存%s恢复稿时，运行上已记的放弃与大纲已提交都不丢（#608）', async (_label, kind) => {
    const raw = '{"blueprints":[{"chapterNumber":1,"title":"未完'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => { options.onVisible({ kind: 'delta', text: raw }); return { finishReason: 'length', usage: null } })
    const f = fixture(dispatch), run = f.owner.begin(kind === 'blueprint' ? directorySelection(f) : outlineSelection(f, 3))
    if (kind === 'blueprint') await f.owner.execute({ handle: run.handle, invocationNonce: 'failed', task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    const repository = new GenerationRunRepository(() => f.db), context = f.owner.readContext(run.handle)
    f.owner.setRecoveryAbandoned({ handle: run.handle, abandoned: true })
    f.db.transaction(() => repository.recordPlotOutlineCommitWithinTransaction(run.handle.runId)).immediate()
    f.db.transaction(() => kind === 'blueprint'
      ? f.owner.commitBlueprintAuthorEdit({ mode: 'replace-range', operationId: 'author-blueprint', startChapter: 1, endChapter: 1,
        blueprints: parseTextBlueprintsStrict(JSON.stringify([blueprint(1)]), 1, 1, shown('zh-CN'), 'author'),
        authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.blueprintRecovery!.leaseEpoch } })
      : f.owner.commitPlotOutlineAuthorEdit({ synopsis: renderPlotOutlineSynopsis(outlineEntry(1), 1, context.plotOutline!.sourceExpected), expected: context.plotOutline!.sourceExpected,
        authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.plotOutlineRecovery!.leaseEpoch, operationId: 'author-outline', committedRange: { from: 1, to: 1 } } })).immediate()
    expect(repository.recoveryAbandonment(run.handle.runId)).not.toBeNull()
    expect(repository.plotOutlineCommitted(run.handle.runId)).toBe(true)
  })
  it('较新的章节蓝图运行读不出时，跳过它找到较早的恢复稿（#536）', async () => {
    const raw = '{"blueprints":[{"chapterNumber":1,"title":"未完'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => { options.onVisible({ kind: 'delta', text: raw }); return { finishReason: 'length', usage: null } })
    const f = fixture(dispatch)
    const older = f.owner.begin(directorySelection(f))
    await f.owner.execute({ handle: older.handle, invocationNonce: 'failed', task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    const newer = f.owner.begin({ ...directorySelection(f), uiActionNonce: 'newer-blueprint' })
    f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.sourceManifest.policy.version','unknown-policy') WHERE run_id=?").run(newer.handle.runId)
    expect(() => f.owner.readContext(newer.handle)).toThrow()
    expect(f.owner.findBlueprintRecovery()).toMatchObject({ handle: older.handle, blueprintRecovery: { draft: raw, writeState: 'ready' } })
  })
  it('keeps author guidance and chapter notes when a full directory run regenerates existing chapters', async () => {
    const regenerated = blueprint(1, '重新生成后的关键事件。')
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>()
      .mockImplementationOnce(async (_request, options) => { options.onVisible({ kind: 'delta', text: JSON.stringify([regenerated]) }); return { finishReason: 'stop', usage: null } })
      .mockImplementationOnce(async (_request, options) => { options.onVisible({ kind: 'delta', text: '{"blueprints":[{"chapterNumber":2,"title":"未完' }); return { finishReason: 'length', usage: null } })
    const f = fixture(dispatch)
    const authored = { userGuidance: '这一章只写雨夜，不要提前揭底。', notes: '定稿要点：林岚拿到了信。', notesUpdatedAt: '2026-10-20 08:00:00' }
    BlueprintRepository.upsert({ ...blueprint(1, '旧的关键事件。'), ...authored })
    const run = f.owner.begin(directorySelection(f))
    const execute = (invocationNonce: string) => f.owner.execute({ handle: run.handle, invocationNonce,
      task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    await execute('complete-prefix')
    await execute('incomplete-next')
    const range = { startChapter: 1, endChapter: 3 }
    f.db.transaction(() => {
      const receipt = BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'regenerate-prefix', startChapter: 1, endChapter: 1,
        blueprints: parseTextBlueprintsStrict(JSON.stringify([regenerated]), 1, 1, shown('zh-CN')) }, () => f.owner.assertSourcesCurrent(run.handle, range))
      f.owner.recordDirectoryCommit(run.handle, range, receipt)
    }).immediate()
    expect(BlueprintRepository.getAll().find(item => item.chapterNumber === 1)).toMatchObject({ keyEvents: '重新生成后的关键事件。', ...authored })
    expect(f.owner.readContext(run.handle).planningContinuation).toMatchObject({ state: 'ready', remainingRange: { from: 2, to: 3 } })
  })
  it.each(['directory-progress', 'author-saved'] as const)('rejects blueprint recovery writes when rebuilding sources fails after %s', async prefixKind => {
    const raw = '{"blueprints":[{"chapterNumber":2,"title":"未完'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>()
      .mockImplementationOnce(async (_request, options) => { options.onVisible({ kind: 'delta', text: JSON.stringify([blueprint(1)]) }); return { finishReason: 'stop', usage: null } })
      .mockImplementationOnce(async (_request, options) => { options.onVisible({ kind: 'delta', text: raw }); return { finishReason: 'length', usage: null } })
    const f = fixture(dispatch), run = f.owner.begin(directorySelection(f))
    const execute = (invocationNonce: string) => f.owner.execute({ handle: run.handle, invocationNonce,
      task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
    const prefix: BlueprintRangeCommitRequest = { mode: 'replace-range', operationId: 'valid-prefix', startChapter: 1, endChapter: 1,
      blueprints: [blueprint(1)] }
    await execute('complete-prefix')
    await execute('incomplete-next')
    if (prefixKind === 'directory-progress') f.db.transaction(() => {
      const range = { startChapter: 1, endChapter: 3 }
      const receipt = BlueprintRepository.commitRange(prefix, () => f.owner.assertSourcesCurrent(run.handle, range))
      f.owner.recordDirectoryCommit(run.handle, range, receipt)
    }).immediate()
    const authorRecovery = { sourceHandle: run.handle, leaseEpoch: f.owner.readContext(run.handle).blueprintRecovery!.leaseEpoch }
    const savedPrefix = { ...prefix, authorRecovery }
    if (prefixKind === 'author-saved') f.db.transaction(() => f.owner.commitBlueprintAuthorEdit(savedPrefix)).immediate()
    expect(f.owner.readContext(run.handle).planningContinuation).toMatchObject({ state: 'ready', remainingRange: { from: 2, to: 3 } })
    expect(BlueprintRepository.getAll().find(item => item.chapterNumber === 1)?.keyEvents).toBe(blueprint(1).keyEvents)
    const request = prefixKind === 'author-saved' ? savedPrefix : { ...prefix, authorRecovery, operationId: 'repair-next',
      startChapter: 2, endChapter: 2, blueprints: [blueprint(2)] }
    const save = () => f.db.transaction(() => f.owner.commitBlueprintAuthorEdit(request)).immediate()
    const rows = BlueprintRepository.getAll(), operations = f.db.prepare('SELECT * FROM blueprint_commit_operations').all()
    const attempts = f.db.prepare('SELECT * FROM generation_attempts').all(), runs = f.db.prepare('SELECT * FROM generation_runs').all()
    const writingSkillsPath = path.join(f.root, 'project', 'writing-skills.json')
    fs.writeFileSync(writingSkillsPath, JSON.stringify({ version: 2, bindings: {} }))
    const context = f.owner.readContext(run.handle)
    expect.soft(context.planningContinuation).toMatchObject({ state: 'source-changed', remainingRange: { from: 2, to: 3 } })
    expect.soft(context.blueprintRecovery).toMatchObject({ draft: raw, editRange: { from: 2, to: 3 },
      writeState: prefixKind === 'author-saved' ? 'author-saved' : 'source-changed' })
    expect.soft(() => f.owner.restart(run.handle, { ...directorySelection(f, 2), uiActionNonce: 'blocked-next' }))
      .toThrow('GENERATION_PLANNING_CONTINUATION_SOURCE_CHANGED')
    expect.soft(save).toThrow(prefixKind === 'author-saved' ? 'GENERATION_SOURCE_CHANGED' : 'GENERATION_BLUEPRINT_AUTHOR_SOURCE_CHANGED')
    expect.soft(BlueprintRepository.getAll()).toEqual(rows)
    expect.soft(f.db.prepare('SELECT * FROM blueprint_commit_operations').all()).toEqual(operations)
    expect.soft(f.db.prepare('SELECT * FROM generation_runs').all()).toEqual(runs)
    expect.soft(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(1)
    expect.soft(f.db.prepare('SELECT * FROM generation_attempts').all()).toEqual(attempts)
    fs.unlinkSync(writingSkillsPath)
    expect(save().idempotent).toBe(prefixKind === 'author-saved')
    expect(save().idempotent).toBe(true)
    expect(f.db.prepare('SELECT * FROM generation_attempts').all()).toEqual(attempts)
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
  it.each(['clear', 'orphan'] as const)('rejects author-save and restart replay after %s without invalidating an independent new root', async cause => {
    const f = fixture(), run = f.owner.begin(directorySelection(f))
    const request: BlueprintRangeCommitRequest = { mode: 'replace-range', operationId: 'saved-author-prefix', startChapter: 1, endChapter: 1,
      blueprints: [blueprint(1)], authorRecovery: { sourceHandle: run.handle, leaseEpoch: 'epoch-1' } }
    const save = () => f.db.transaction(() => f.owner.commitBlueprintAuthorEdit(request)).immediate()
    save()
    const restart = { ...directorySelection(f, 2), uiActionNonce: 'independent-author-action' }
    const next = f.owner.restart(run.handle, restart)
    expect(f.owner.restart(run.handle, restart).handle).toEqual(next.handle)
    const receipt = f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(run.handle.runId)
    if (cause === 'clear') BlueprintRepository.clearAll()
    else f.db.prepare('DELETE FROM blueprint_commit_operations WHERE operation_id=?').run(request.operationId)
    const code = cause === 'clear' ? 'GENERATION_BLUEPRINTS_CLEARED' : 'GENERATION_BLUEPRINT_AUTHOR_RECEIPT_INVALID'
    expect(() => save()).toThrow(code)
    expect(() => f.owner.restart(run.handle, restart)).toThrow(code)
    expect(f.owner.readContext(run.handle)).toMatchObject({ blueprintRecovery: { writeState: 'unavailable', editRange: null, saved: null, diagnostic: { code } } })
    expect(f.owner.readContext(run.handle).planningContinuation).toBeUndefined()
    if (cause === 'orphan') {
      expect(f.owner.readContext(next.handle).planningContinuation?.state).toBe('ready')
      expect(() => f.owner.assertSourcesCurrent(next.handle, { startChapter: 2, endChapter: 3 })).not.toThrow()
      BlueprintRepository.clearAll()
      expect(f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(run.handle.runId)).toBe(receipt)
      expect(new GenerationRunRepository(() => f.db).readBlueprintRecovery(run.handle.runId).kind).toBe('invalid')
    }
  })
  it('rolls back corrected blueprints if the author receipt cannot persist and rejects malformed identities', () => {
    const f = fixture(), run = f.owner.begin(directorySelection(f)), context = f.owner.readContext(run.handle)
    const request: BlueprintRangeCommitRequest = { mode: 'replace-range', operationId: 'author-atomic', startChapter: 1, endChapter: 1,
      blueprints: [blueprint(1)], authorRecovery: { sourceHandle: run.handle, leaseEpoch: context.blueprintRecovery!.leaseEpoch } }
    const before = BlueprintRepository.getAll()
    expect(() => f.db.transaction(() => f.owner.commitBlueprintAuthorEdit({ ...request, blueprints: [{ ...blueprint(1), characters: ['林岚', '林岚'] }] })).immediate()).toThrow()
    const write = vi.spyOn(GenerationRunRepository.prototype, 'recordBlueprintAuthorEdit').mockImplementationOnce(() => { throw new Error('TEST_RECEIPT_STORAGE_FAILED') })
    try { expect(() => f.db.transaction(() => f.owner.commitBlueprintAuthorEdit(request)).immediate()).toThrow('TEST_RECEIPT_STORAGE_FAILED') }
    finally { write.mockRestore() }
    expect(BlueprintRepository.getAll()).toEqual(before)
    expect(f.db.prepare('SELECT COUNT(*) FROM blueprint_commit_operations').pluck().get()).toBe(0)
  })
  describe('恢复稿保存时衔接字段以谁为准', () => {
    const truncatedCandidate = (items: object[]) => JSON.stringify({ blueprints: items }).slice(0, -2) + ',{"chapterNumber":3,"title":"未完'
    const recover = async (settled: BlueprintData[], candidate: object[]) => {
      const raw = truncatedCandidate(candidate)
      const f = fixture(vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => { options.onVisible({ kind: 'delta', text: raw }); return { finishReason: 'length', usage: null } }))
      for (const item of settled) BlueprintRepository.upsert(item, f.db)
      const run = f.owner.begin(directorySelection(f))
      await f.owner.execute({ handle: run.handle, invocationNonce: 'failed', task: { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' } })
      const leaseEpoch = f.owner.readContext(run.handle).blueprintRecovery!.leaseEpoch
      const save = (authored: object[], operationId: string, endChapter = 3) => f.db.transaction(() => f.owner.commitBlueprintAuthorEdit({ mode: 'replace-range', operationId, startChapter: 1, endChapter,
        blueprints: parseTextBlueprintsStrict(JSON.stringify(authored), 1, endChapter, shown('zh-CN'), 'author'), authorRecovery: { sourceHandle: run.handle, leaseEpoch } })).immediate()
      const saved = (chapterNumber: number) => BlueprintRepository.getAll(f.db).find(item => item.chapterNumber === chapterNumber)
      return { f, run, save, saved }
    }
    it('恢复稿里模型改写了库里已定的「本章不要写」，作者只改标题就保存，库里已定的值不被换掉', async () => {
      const candidate = [blueprint(1), { ...blueprint(2), mustAvoid: '模型：本章不写反派' }]
      const { save, saved } = await recover([{ ...blueprint(2), mustAvoid: '作者：本章不揭示信的来历' }], candidate)
      save([{ ...candidate[0]!, title: '作者改的标题' }, candidate[1]!, blueprint(3)], 'author-title-only')
      expect(saved(1)?.title).toBe('作者改的标题')
      expect(saved(2)?.mustAvoid).toBe('作者：本章不揭示信的来历')
    })
    it('saves the bridge fields the author corrected in the recovery draft over the stored ones and keeps those left empty', async () => {
      const settled = { ...blueprint(2), startState: '库里的起点', endState: '库里的终点', mustAvoid: '库里的禁区' }
      const modelChapter2 = { ...blueprint(2), startState: '模型的起点', endState: '模型的终点', mustAvoid: '模型的禁区' }
      const { f, run, save, saved } = await recover([settled], [blueprint(1), modelChapter2])
      const authored = [blueprint(1), { ...modelChapter2, startState: '', endState: '作者改过的终点', mustAvoid: '作者改过的禁区' }, blueprint(3)]
      save(authored, 'author-corrected-bridge')
      expect(saved(2)).toMatchObject({ startState: '库里的起点', endState: '作者改过的终点', mustAvoid: '作者改过的禁区' })
      expect(f.owner.readContext(run.handle).blueprintRecovery).toMatchObject({ writeState: 'author-saved' })
      expect(save(authored, 'author-corrected-bridge').idempotent).toBe(true)
      expect(saved(2)).toMatchObject({ endState: '作者改过的终点', mustAvoid: '作者改过的禁区' })
    })
    it('候选原文里这一章解析不出时，作者提交的不同值不换掉库里已定的值，库里空着的项照常写入', async () => {
      const { save, saved } = await recover([{ ...blueprint(3), mustAvoid: '作者：第三章不写决战' }], [blueprint(1), blueprint(2)])
      save([blueprint(1), blueprint(2), { ...blueprint(3), mustAvoid: '恢复稿里改的禁区', endState: '恢复稿里写的终点' }], 'author-unparsed-chapter')
      expect(saved(3)).toMatchObject({ mustAvoid: '作者：第三章不写决战', endState: '恢复稿里写的终点' })
    })
    it('只存前两章且库里已定值盖过了提交值时，剩下的章仍能接着生成', async () => {
      const candidate = [blueprint(1), { ...blueprint(2), mustAvoid: '模型：本章不写反派' }]
      const { f, run, save, saved } = await recover([{ ...blueprint(2), mustAvoid: '作者：本章不揭示信的来历' }], candidate)
      save(candidate, 'author-prefix-settled', 2)
      expect(saved(2)?.mustAvoid).toBe('作者：本章不揭示信的来历')
      expect(f.owner.readContext(run.handle).blueprintRecovery).toMatchObject({ writeState: 'author-saved' })
      expect(save(candidate, 'author-prefix-settled', 2).idempotent).toBe(true)
      const next = f.owner.restart(run.handle, { ...directorySelection(f, 3), uiActionNonce: 'blueprint-rest' })
      expect(f.owner.readContext(next.handle).planningContinuation).toMatchObject({ remainingRange: { from: 3, to: 3 } })
    })
  })
})

describe('frozen planning roots', () => {
  const fullIntent: ArchitecturePlanningIntent = { version: 'architecture-action-v1',
    priorSteps: ['premise', 'characters', 'worldbuilding'], synopsisRange: { from: 1, to: 10 } }
  function planningFixture() {
    const f = fixture()
    f.db.prepare('UPDATE project_core SET total_chapters=200').run()
    Object.assign(f.model, { provider: 'deepseek', baseUrl: 'https://api.deepseek.com', modelName: 'deepseek-v4-flash',
      maxTokens: 65536, reasoningOverride: 'high',
      capabilities: { contextWindowTokens: 262144, maxOutputTokens: 65536, reasoning: true, structuredOutput: true, usage: true },
    } satisfies Partial<ModelProfile>)
    return f
  }
  const architectureSelection = (f: ReturnType<typeof fixture>, intent: ArchitecturePlanningIntent, operation = 'generate-core-seed'): BeginGenerationRequest => ({
    operation, uiActionNonce: operation, modelId: f.model.id, selectedDraftIds: [], selectedFinalizedDraftIds: [],
    promptKeys: [operation === 'generate-plot-outline' ? 'synopsis' : 'premise'], skillStages: ['planning'], output: 'visible-text',
    authorInputs: [{ id: 'architecture:author-config', text: '{"totalChapters":200}' },
      { id: 'architecture:planning-intent', text: JSON.stringify(intent) }],
  })
  const directorySelection = (f: ReturnType<typeof fixture>, chapters: number): BeginGenerationRequest => ({
    operation: 'chapter-blueprint-directory', uiActionNonce: 'directory', modelId: f.model.id, selectedDraftIds: [], selectedFinalizedDraftIds: [],
    selectedBlueprintChapterNumbers: Array.from({ length: chapters }, (_, index) => index + 1),
    promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data',
    authorInputs: [{ id: 'directory:pacing-guidance', text: '' },
      { id: 'directory:author-config', text: JSON.stringify({ totalChapters: chapters }) },
      { id: 'directory:requested-range', text: JSON.stringify({ mode: 'full', startChapter: 1, endChapter: chapters }) }],
  })
  const plotTask: GenerationTask = { purpose: 'generate-plot-outline', output: 'visible-text', reasoningStage: 'planning', messages: [{ role: 'user', content: 'x' }] }
  async function legacyPlanningRun(f: ReturnType<typeof fixture>, intent: ArchitecturePlanningIntent) {
    const selection = architectureSelection(f, intent, 'generate-plot-outline')
    const current = { ...MAIN_GENERATION_POLICY, version: 's07-planning-v1' as const, budget: { ...MAIN_GENERATION_POLICY.budget, maxOutputPerRequest: 65536 } }
    const requests = Math.max(32, 2 * (intent.synopsisRange!.to - intent.synopsisRange!.from + 1))
    const policy = { ...current, budget: { ...current.budget, maxPhysicalRequests: requests, maxTokenLiability: requests * 65536,
      maxActiveElapsedMs: requests * 112500 }, planning: { kind: 'architecture' as const, intent, outlineProtocol: 'legacy-range-v1' as const } }
    const binding = buildGenerationSourceBinding({ db: f.db, projectStorageRoot: path.join(f.root, 'project'), globalDataRoot: path.join(f.root, 'global'),
      readBuiltinPrompt: (key, language) => JSON.stringify(getBuiltinPromptTemplate(key, language)), readBuiltinSkill: readBuiltinWritingSkill },
    { ...selection, projectId: 'project', epoch: 'epoch-1', modelReceipt: safeGenerationModelReceipt(createModelExecutionLeaseReceipt(f.model, { leaseId: 'legacy', createdAt: 0, expiresAt: 1 })),
      policy, outputContract: 'visible-text' }).binding
    const saved = new GenerationRunRepository(() => f.db).open({ ...binding, operation: selection.operation, uiActionNonce: selection.uiActionNonce,
      frozenInputHash: textHash(JSON.stringify([binding.fingerprint, binding.contextSnapshotId, selection.output])), budget: policy.budget })
    new GenerationRunRepository(() => f.db).pause(saved.rootActionId)
    return f.owner.resume({ projectId: 'project', epoch: 'epoch-1', rootActionId: saved.rootActionId, runId: saved.runId })
  }

  it('freezes the complete architecture on premise, shares liability with synopsis, and restores its exact chapter policy', async () => {
    const fetch = syntheticStream(), f = planningFixture()
    const root = f.owner.begin(architectureSelection(f, fullIntent))
    expect(root.ledger!.policy).toEqual({ maxPhysicalRequests: 32, maxTokenLiability: 8388608, maxOutputPerRequest: 65536, maxActiveElapsedMs: 3600000 })
    const repository = new GenerationRunRepository(() => f.db)
    const policy = repository.get(root.handle.runId).binding.sourceManifest.policy
    expect(policy).toMatchObject({ version: 's07-capacity-v2', planning: { kind: 'architecture', intent: fullIntent, outlineProtocol: PLOT_OUTLINE_PROTOCOL }, budget: root.ledger!.policy })
    await f.owner.execute({ handle: root.handle, invocationNonce: 'premise', task: { ...plotTask, purpose: 'generate-core-seed' } })
    const childSelection = { ...architectureSelection(f, fullIntent, 'generate-plot-outline'), parentRootActionId: root.handle.rootActionId }
    expect(() => f.owner.begin({ ...childSelection, ...architectureSelection(f, { ...fullIntent, synopsisRange: { from: 1, to: 9 } }, 'generate-plot-outline') }))
      .toThrow('GENERATION_PLANNING_INTENT_CHANGED')
    expect(() => f.owner.begin({ ...childSelection, operation: 'chapter-blueprint-directory' })).toThrow('GENERATION_PLANNING_INTENT_INVALID')
    const child = f.owner.begin(childSelection)
    expect(child.handle.rootActionId).toBe(root.handle.rootActionId)
    expect(repository.get(child.handle.runId).binding.sourceManifest.policy).toEqual(policy)
    expect(child.ledger).toMatchObject({ tokenLiability: 62, physicalRequests: 1 })
    const reopened = f.reopen(), resumed = await reopened.resume(child.handle)
    expect(resumed.ledger!.policy).toEqual(root.ledger!.policy)
    await reopened.execute({ handle: resumed.handle, invocationNonce: 'synopsis', task: outlineTask(resumed.plotOutline!) })
    expect(fetch.mock.calls.map(call => JSON.parse(String(call[1].body)).max_tokens)).toEqual([65536, 65536])
    expect(new GenerationRunRepository(() => f.db).get(child.handle.runId).binding.sourceManifest.policy).toEqual(policy)
    expect(reopened.read(resumed.handle).ledger).toMatchObject({ tokenLiability: 124, physicalRequests: 2 })
  })

  it('freezes selected subsets and refuses an unselected child or invalid range before creating a run', () => {
    const f = planningFixture()
    const intent: ArchitecturePlanningIntent = { version: 'architecture-action-v1', priorSteps: ['worldbuilding'], synopsisRange: { from: 151, to: 160 } }
    const root = f.owner.begin(architectureSelection(f, intent, 'generate-world-building'))
    expect(root.ledger!.policy.maxPhysicalRequests).toBe(32)
    expect(() => f.owner.begin({ ...architectureSelection(f, intent), parentRootActionId: root.handle.rootActionId })).toThrow('GENERATION_PLANNING_OPERATION_NOT_SELECTED')
    for (const invalid of [
      { ...fullIntent, priorSteps: ['characters', 'characters'] },
      { ...fullIntent, synopsisRange: { from: 1, to: 201 } },
      { ...fullIntent, synopsisRange: { from: 1, to: Number.MAX_SAFE_INTEGER + 1 } },
    ]) {
      const request = architectureSelection(f, fullIntent)
      request.authorInputs![1].text = JSON.stringify(invalid)
      expect(() => f.owner.begin(request)).toThrow('GENERATION_PLANNING_INTENT_INVALID')
    }
    const overflow = architectureSelection(f, { ...fullIntent, synopsisRange: { from: 1, to: Number.MAX_SAFE_INTEGER } })
    overflow.authorInputs![0].text = JSON.stringify({ totalChapters: Number.MAX_SAFE_INTEGER })
    expect(() => f.owner.begin(overflow)).toThrow('GENERATION_PLANNING_RANGE_INVALID')
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()).toBe(1)
  })

  it('refuses unknown saved policies and a root ledger that disagrees with its frozen planning budget', async () => {
    const fetch = syntheticStream(), f = planningFixture()
    const run = f.owner.begin(architectureSelection(f, fullIntent))
    const bindingJson = f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(run.handle.runId)
    f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.sourceManifest.policy.version','future-policy') WHERE run_id=?").run(run.handle.runId)
    await expect(f.owner.resume(run.handle)).rejects.toThrow('GENERATION_POLICY_UNSUPPORTED')
    f.db.prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=?').run(bindingJson, run.handle.runId)
    f.db.prepare("UPDATE generation_roots SET budget_json=json_set(budget_json,'$.maxPhysicalRequests',221) WHERE root_action_id=?").run(run.handle.rootActionId)
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'mismatch', task: plotTask })).rejects.toThrow('GENERATION_POLICY_BUDGET_MISMATCH')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('dispatches 40 normal directory requests for a 200 chapter scope across a real reopen under one finite root', async () => {
    const fetch = syntheticStream(), f = planningFixture()
    let owner = f.owner, run = await frozenAggregateRun(f, directorySelection(f, 200))
    const original = run.handle.rootActionId
    expect(run.ledger!.policy).toEqual({ maxPhysicalRequests: 561, maxTokenLiability: 147062784, maxOutputPerRequest: 65536, maxActiveElapsedMs: 63112500 })
    for (let batch = 0; batch < 40; batch++) {
      if (batch === 20) { owner = f.reopen(); run = await owner.resume(run.handle) }
      const result = await owner.execute({ handle: run.handle, invocationNonce: `batch-${batch}`, task: {
        purpose: 'chapter-blueprint-directory', output: 'structured-data', reasoningStage: 'planning',
        messages: [{ role: 'user', content: `Chapters ${batch * 5 + 1}-${batch * 5 + 5}` }],
        budgetDemand: { kind: 'structured-items', writingLanguage: 'zh-CN', requestedItems: 5 },
      } })
      expect(result.outcome.status).toBe('completed')
    }
    const budget = new GenerationRunRepository(() => f.db).budget(original)
    expect(fetch).toHaveBeenCalledTimes(40)
    expect(budget.attempts).toHaveLength(40)
    expect(budget.attempts.every(attempt => attempt.status === 'settled' && attempt.requestedOutputTokens === 65536)).toBe(true)
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(1)
  })

  it.each([
    { name: '64K user', changes: {}, expected: 65536 },
    { name: 'user', changes: { maxTokens: 16384 }, expected: 16384 },
    { name: 'provider', changes: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', modelName: 'gpt-4.1' }, expected: 32768 },
    { name: 'context', changes: { capabilities: { contextWindowTokens: 4096, maxOutputTokens: 65536, reasoning: true, structuredOutput: true, usage: true } }, expected: 2048 },
  ] satisfies { name: string; changes: Partial<ModelProfile>; expected: number }[])('honors the $name bound on a standalone plot wire', async ({ changes, expected }) => {
    const fetch = syntheticStream(), f = planningFixture()
    Object.assign(f.model, changes)
    const intent: ArchitecturePlanningIntent = { version: 'architecture-action-v1', priorSteps: [], synopsisRange: { from: 11, to: 60 } }
    const run = await legacyPlanningRun(f, intent)
    expect(run.ledger!.policy.maxPhysicalRequests).toBe(100)
    await f.owner.execute({ handle: run.handle, invocationNonce: 'plot', task: plotTask })
    const wire = JSON.parse(String(fetch.mock.calls[0]![1].body))
    expect(wire.max_completion_tokens ?? wire.max_tokens).toBe(expected)
  })

  it('retains unknown usage liability without narrowing any request and stops at the request count', async () => {
    const fetch = syntheticStream(false), f = planningFixture()
    Object.assign(f.model, { provider: 'openai', baseUrl: 'https://compatible.example/v1', modelName: 'custom-model', reasoningOverride: 'auto' })
    const run = await legacyPlanningRun(f, { version: 'architecture-action-v1', priorSteps: [], synopsisRange: { from: 1, to: 1 } })
    for (let request = 0; request < 32; request++) await f.owner.execute({ handle: run.handle, invocationNonce: `unknown-${request}`, task: plotTask })
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).max_tokens).toBe(65536)
    expect(JSON.parse(String(fetch.mock.calls[31]![1].body)).max_tokens).toBe(65536)
    const budget = new GenerationRunRepository(() => f.db).budget(run.handle.rootActionId)
    expect(budget.attempts.every(attempt => attempt.status === 'unknown')).toBe(true)
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'exhausted', task: plotTask })).rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
    expect(fetch).toHaveBeenCalledTimes(32)
  })

  it('resumes a pre-planning root and its child at the original 32K cap without upgrading its manifest', async () => {
    const fetch = syntheticStream(), f = planningFixture(), selection = architectureSelection(f, fullIntent, 'generate-plot-outline')
    selection.authorInputs = selection.authorInputs!.filter(input => input.id !== 'architecture:planning-intent')
    const binding = buildGenerationSourceBinding({ db: f.db, projectStorageRoot: path.join(f.root, 'project'), globalDataRoot: path.join(f.root, 'global'),
      readBuiltinPrompt: (key, language) => JSON.stringify(getBuiltinPromptTemplate(key, language)), readBuiltinSkill: readBuiltinWritingSkill },
    { ...selection, projectId: 'project', epoch: 'epoch-1', modelReceipt: safeGenerationModelReceipt(createModelExecutionLeaseReceipt(f.model, { leaseId: 'legacy', createdAt: 0, expiresAt: 1 })),
      policy: MAIN_GENERATION_POLICY, outputContract: 'visible-text' }).binding
    const legacy = new GenerationRunRepository(() => f.db).open({ ...binding, operation: selection.operation, uiActionNonce: selection.uiActionNonce,
      frozenInputHash: textHash(JSON.stringify([binding.fingerprint, binding.contextSnapshotId, selection.output])), budget: MAIN_GENERATION_POLICY.budget })
    const owner = f.reopen(), restored = await owner.resume({ projectId: 'project', epoch: 'epoch-1', rootActionId: legacy.rootActionId, runId: legacy.runId })
    const child = owner.begin({ ...architectureSelection(f, fullIntent, 'generate-plot-outline'), uiActionNonce: 'legacy-child', parentRootActionId: restored.handle.rootActionId })
    await owner.execute({ handle: child.handle, invocationNonce: 'legacy-plot', task: plotTask })
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).max_tokens).toBe(32768)
    expect(new GenerationRunRepository(() => f.db).get(child.handle.runId).binding.sourceManifest.policy).toEqual(MAIN_GENERATION_POLICY)
    expect(restored.ledger!.policy).toEqual(MAIN_GENERATION_POLICY.budget)
  })
})

describe('automatic short outline binding', () => {
  const base = '原目标：读信。作者约束：不得离开房间。'
  const outlinePrompt = '短细纲输入'
  const outline = '前驱：信已送到；行动：在房内读信；结果：获知消息。'
  const composed = `${base}\n\n${draftShortOutlineBlock('zh-CN', outline)}`
  const decision = { version: 1 as const, verdict: 'admitted' as const,
    promptHash: textHash(base), shortOutlinePromptHash: textHash(outlinePrompt),
    capacity: { maxInputUnits: 8000, methodVersion: 'utf8-bytes-v1' as const, admittedUnits: 1 },
    coverage: { required: 1, included: 1, complete: true }, included: [{ sourceId: 'author:required', revision: 1, contentHash: 'a'.repeat(64), category: 'author' as const, required: true, units: 1 }], omitted: [] }
  const outlineTask = { purpose: DRAFT_SHORT_OUTLINE_PURPOSE, output: 'visible-text' as const, messages: [{ role: 'user' as const, content: outlinePrompt }] }
  const draftTask = (content: string) => ({ ...task, messages: [{ role: 'user' as const, content }] })
  it('generates and saves three chapters with edited blueprints in one owner session', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>()
    const f = fixture(dispatch)
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章'),(3,'第三章')")
    const roots = new Set<string>(), runs = new Set<string>(), outlineArtifacts = new Set<string>()
    for (const chapterNumber of [1, 2, 3]) {
      f.db.prepare('UPDATE blueprints SET title=? WHERE chapter_number=?').run(`作者修改后的第${chapterNumber}章`, chapterNumber)
      const chapterOutline = `第${chapterNumber}章：${outline}`, prose = `第${chapterNumber}章清晨，林岚带着昨日的线索走向城门。`
      for (const text of [chapterOutline, prose]) dispatch.mockImplementationOnce(async (_request, options) => {
        options.onVisible({ kind: 'delta', text })
        return { finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30,
          reasoningTokens: null, accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true } }
      })
      const run = f.owner.begin({ ...f.begin, chapterNumber, uiActionNonce: `chapter-${chapterNumber}`, materialDecision: decision,
        selectedBlueprintChapterNumbers: [chapterNumber], authorInputs: [{ id: 'draft:target-units', text: '20' }] })
      roots.add(run.handle.rootActionId); runs.add(run.handle.runId)
      await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineTask })
      const context = f.owner.readContext(run.handle)
      expect(context.draftShortOutline?.completedOutput).toBe(chapterOutline)
      outlineArtifacts.add(context.draftShortOutline!.artifactIds[0]!)
      const drafted = await f.owner.execute({ handle: run.handle, invocationNonce: 'prose',
        task: draftTask(`${base}\n\n${draftShortOutlineBlock('zh-CN', chapterOutline)}`) })
      const visible = sanitizeDraftText(drafted.outcome.content)
      f.owner.composeVisible(run.handle, [drafted.outcome.receipt.visibleArtifact.artifactId], textHash(visible), DRAFT_VISIBLE_TEXT_VERSION)
      expect(f.owner.commitDraft({ handle: run.handle, chapterNumber, source: 'write', expectedCompositionHash: textHash(visible) }).content).toBe(prose)
      expect(f.owner.readContext(run.handle).draftSave.kind).toBe('current')
      expect(f.owner.read(run.handle).ledger?.physicalRequests).toBe(2)
    }
    expect([roots.size, runs.size, outlineArtifacts.size]).toEqual([3, 3, 3])
    expect(dispatch).toHaveBeenCalledTimes(6)
  })
  it('retries one settled empty outline under the original root and preserves old invocations across reopen', async () => {
    let calls = 0
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      if (++calls > 1) options.onVisible({ kind: 'delta', text: outline })
      return { finishReason: calls === 1 ? 'length' : 'stop', usage: {
        promptTokens: 8093, completionTokens: 1712, totalTokens: 9805, reasoningTokens: 1712,
        accounting: 'unknown', totalIncludesReasoning: true, trusted: true,
      } }
    })
    const f = fixture(dispatch)
    Object.assign(f.model, { provider: 'custom', modelName: 'hand-entered', capabilities: null })
    const run = f.owner.begin({ ...f.begin, materialDecision: decision })
    const failed = await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineTask })
    const failedAttemptId = failed.outcome.receipt.visibleArtifact.attemptId
    const before = f.db.prepare('SELECT * FROM generation_attempts WHERE attempt_id=?').get(failedAttemptId)
    const owner = f.reopen(), resumed = await owner.resume(run.handle)
    expect(owner.readContext(resumed.handle).draftShortOutline?.retry).toEqual({ kind: 'available', failedAttemptId })
    const [retried, duplicate] = await Promise.all([
      owner.retryDraftShortOutline({ handle: resumed.handle, failedAttemptId }),
      owner.retryDraftShortOutline({ handle: resumed.handle, failedAttemptId }),
    ])
    expect(retried.outcome).toMatchObject({ status: 'completed', content: outline })
    expect(duplicate.outcome.receipt.visibleArtifact).toEqual(retried.outcome.receipt.visibleArtifact)
    expect(retried.run.handle.rootActionId).toBe(run.handle.rootActionId)
    expect(retried.run.ledger).toMatchObject({ physicalRequests: 2, tokenLiability: 19610 })
    expect(f.db.prepare('SELECT * FROM generation_attempts WHERE attempt_id=?').get(failedAttemptId)).toEqual(before)
    expect(owner.readContext(resumed.handle).draftShortOutline?.retry).toEqual({ kind: 'unavailable' })
    const reopened = f.reopen(), next = await reopened.resume(resumed.handle)
    expect((await reopened.retryDraftShortOutline({ handle: next.handle, failedAttemptId })).outcome.content).toBe(outline)
    expect((await reopened.execute({ handle: next.handle, invocationNonce: 'outline', task: outlineTask })).outcome.content).toBe('')
    await expect(reopened.execute({ handle: next.handle, invocationNonce: 'outline', task: { ...outlineTask, reasoningStage: 'general' } })).rejects.toThrow('GENERATION_INVOCATION_CONFLICT')
    await expect(reopened.execute({ handle: next.handle, invocationNonce: 'third', task: outlineTask })).rejects.toThrow('GENERATION_DRAFT_SHORT_OUTLINE_ALREADY_ATTEMPTED')
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
  it('sends a hand-entered model through the native adapter for outline then prose with unknown usage', async () => {
    const f = fixture()
    Object.assign(f.model, { provider: 'custom', baseUrl: 'http://localhost:8000/v1', modelName: 'hand-entered', capabilities: null })
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      expect(body.model).toBe('hand-entered')
      expect(body).not.toHaveProperty('reasoning_effort')
      const content = body.messages[0].content === outlinePrompt ? outline : '正文。'
      return { ok: true, body: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`))
        controller.close()
      } }) }
    })
    vi.stubGlobal('fetch', fetch)
    const run = f.owner.begin({ ...f.begin, materialDecision: decision })
    await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineTask })
    const drafted = await f.owner.execute({ handle: run.handle, invocationNonce: 'prose', task: draftTask(composed) })
    expect(drafted.outcome).toMatchObject({ status: 'completed', content: '正文。' })
    expect(drafted.run.ledger).toMatchObject({ physicalRequests: 2 })
    const repository = new GenerationRunRepository(() => f.db)
    expect(repository.budget(run.handle.rootActionId).attempts.every(attempt => attempt.status === 'unknown' && attempt.reservedTokens > 0)).toBe(true)
    const owner = f.reopen(), resumed = await owner.resume(run.handle)
    await owner.execute({ handle: resumed.handle, invocationNonce: 'prose', task: draftTask(composed) })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(owner.readContext(resumed.handle).draftShortOutline?.completedOutput).toBe(outline)
  })
  it.each(['length', 'stop'] as const)('keeps the second %s failure and never authorizes a third outline', async finishReason => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => ({ finishReason,
      usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12, reasoningTokens: null, accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true } }))
    const f = fixture(dispatch), run = f.owner.begin({ ...f.begin, materialDecision: decision })
    const first = await f.owner.execute({ handle: run.handle, invocationNonce: 'first', task: outlineTask })
    const failedAttemptId = first.outcome.receipt.visibleArtifact.attemptId
    const retried = await f.owner.retryDraftShortOutline({ handle: run.handle, failedAttemptId })
    expect(f.owner.readContext(run.handle).draftShortOutline?.retry).toEqual({ kind: 'unavailable' })
    await expect(f.owner.retryDraftShortOutline({ handle: run.handle, failedAttemptId: retried.outcome.receipt.visibleArtifact.attemptId })).rejects.toThrow('GENERATION_DRAFT_SHORT_OUTLINE_RETRY_UNAVAILABLE')
    await f.owner.retryDraftShortOutline({ handle: run.handle, failedAttemptId })
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(f.owner.read(run.handle).ledger?.physicalRequests).toBe(2)
  })
  it.each(['unknown-usage', 'reserved', 'dispatch-marked', 'content_filter', 'unknown-finish', 'blocked', 'cancelled',
    'time-exhausted', 'tokens-exhausted', 'requests-exhausted', 'source-changed', 'model-changed', 'task-changed', 'wrong-attempt',
    'chapter-draft', 'chapter-draft-continuation', 'chapter-draft-no-progress-recovery', 'chapter-draft-condense'] as const)(
    'rejects unsafe outline retry without a new attempt: %s', async state => {
      const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => ({
        finishReason: state === 'content_filter' ? 'content_filter' : state === 'unknown-finish' ? 'unknown' : 'length',
        usage: state === 'unknown-usage' ? null : { promptTokens: 10, completionTokens: 2, totalTokens: 12,
          reasoningTokens: null, accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true },
      }))
      const f = fixture(dispatch), run = f.owner.begin({ ...f.begin, materialDecision: decision })
      const first = await f.owner.execute({ handle: run.handle, invocationNonce: 'first', task: outlineTask })
      const failedAttemptId = first.outcome.receipt.visibleArtifact.attemptId
      const repository = new GenerationRunRepository(() => f.db)
      if (state === 'blocked') repository.block(run.handle.rootActionId, 'GENERATION_STORAGE_FAILED')
      if (state === 'cancelled') f.owner.cancel(run.handle)
      if (state === 'reserved' || state === 'dispatch-marked') {
        const attempt = repository.receipt(failedAttemptId).attempt
        f.db.prepare('UPDATE generation_attempts SET attempt_json=? WHERE attempt_id=?').run(JSON.stringify({ ...attempt, status: state }), failedAttemptId)
      }
      if (state === 'time-exhausted') f.db.prepare('UPDATE generation_roots SET active_elapsed_ms=? WHERE root_action_id=?').run(MAIN_GENERATION_POLICY.budget.maxActiveElapsedMs, run.handle.rootActionId)
      if (state === 'tokens-exhausted' || state === 'requests-exhausted') f.db.prepare('UPDATE generation_roots SET budget_json=? WHERE root_action_id=?')
        .run(JSON.stringify({ ...MAIN_GENERATION_POLICY.budget, ...(state === 'tokens-exhausted' ? { maxTokenLiability: 12 } : { maxPhysicalRequests: 1 }) }), run.handle.rootActionId)
      if (state === 'source-changed') f.db.exec("UPDATE project_core SET global_guidance='作者改了约束'")
      if (state === 'model-changed') f.model.temperature = 0.1
      if (state === 'task-changed') {
        const stored = JSON.parse(f.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE attempt_id=?').pluck().get(failedAttemptId) as string)
        stored.replayTask.reasoningStage = 'general'
        f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify(stored), failedAttemptId)
      }
      if (state.startsWith('chapter-draft')) repository.reserve(run.handle.runId, 'body-started', 'b'.repeat(64), 100, 20, undefined, state)
      if (state === 'tokens-exhausted' || state === 'requests-exhausted') expect(() => f.owner.readContext(run.handle)).toThrow('GENERATION_POLICY_BUDGET_MISMATCH')
      else if (state !== 'wrong-attempt') expect(f.owner.readContext(run.handle).draftShortOutline?.retry).toEqual({ kind: 'unavailable' })
      await expect(f.owner.retryDraftShortOutline({ handle: run.handle, failedAttemptId: state === 'wrong-attempt' ? 'another-attempt' : failedAttemptId })).rejects.toThrow()
      expect(dispatch).toHaveBeenCalledTimes(1)
    },
  )
  it.each(['reserved', 'dispatch-marked', 'unknown'] as const)('reads an existing %s retry nonce without redispatch', async status => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => ({ finishReason: 'length',
      usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12, reasoningTokens: null, accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true } }))
    const f = fixture(dispatch), run = f.owner.begin({ ...f.begin, materialDecision: decision })
    const first = await f.owner.execute({ handle: run.handle, invocationNonce: 'first', task: outlineTask })
    const failedAttemptId = first.outcome.receipt.visibleArtifact.attemptId
    const repository = new GenerationRunRepository(() => f.db)
    const requestHash = textHash(JSON.stringify([outlineTask, repository.get(run.handle.runId).binding.fingerprint.modelLeaseRevision, repository.get(run.handle.runId).binding.fingerprint.policyHash]))
    const reserved = repository.reserve(run.handle.runId, `draft-short-outline-retry:${failedAttemptId}`, requestHash, 100, 20, undefined, outlineTask.purpose, outlineTask)
    f.db.prepare('UPDATE generation_attempts SET attempt_json=? WHERE attempt_id=?').run(JSON.stringify({ ...reserved.attempt, status }), reserved.attempt.attemptId)
    const receipt = await f.owner.retryDraftShortOutline({ handle: run.handle, failedAttemptId })
    expect(receipt.outcome.finishReason).toBe('unknown')
    expect(receipt.outcome.receipt.visibleArtifact.attemptId).toBe(reserved.attempt.attemptId)
    const reopened = f.reopen(), resumed = await reopened.resume(run.handle)
    expect((await reopened.retryDraftShortOutline({ handle: resumed.handle, failedAttemptId })).outcome.receipt.visibleArtifact.attemptId)
      .toBe(reserved.attempt.attemptId)
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
  it('continues from outline to prose after an owner running notification arrives behind the completed receipt', async () => {
    const emitted: MainGenerationSnapshot[] = []
    let listener: ((snapshot: MainGenerationSnapshot) => void) | undefined
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: dispatch.mock.calls.length === 1 ? outline : '正文。' })
      return { finishReason: 'stop', usage: { promptTokens: 20, completionTokens: 20, totalTokens: 40,
        reasoningTokens: 0, accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true } }
    })
    const f = fixture(dispatch, false, undefined, snapshot => {
      emitted.push(snapshot)
      if (snapshot.status !== 'running') listener?.(snapshot)
    })
    const run = f.owner.begin({ ...f.begin, materialDecision: decision })
    const transport: MainGenerationTransport = {
      read: async handle => f.owner.read(handle),
      execute: request => f.owner.execute(request), cancel: async handle => f.owner.cancel(handle),
      subscribe: (_handle, callback) => { listener = callback; return () => { listener = undefined } },
    }
    const shown = vi.fn()
    const runtime = await createMainOwnedGenerationRuntime({ runHandle: run.handle, onSnapshot: shown }, transport)
    try {
      await expect(runtime.execute(({ session }) => session.complete(outlineTask, { invocationNonce: 'outline' })))
        .resolves.toMatchObject({ status: 'completed', content: outline })
      expect(emitted.map(({ status, revision, durableRevision, text }) => ({ status, revision, durableRevision, text }))).toEqual([
        { status: 'running', revision: 0, durableRevision: 0, text: '' },
        { status: 'running', revision: 1, durableRevision: 1, text: outline },
        { status: 'completed', revision: 1, durableRevision: 1, text: outline },
      ])
      const lateRunning = emitted.filter(snapshot => snapshot.status === 'running').at(-1)
      if (!lateRunning || !listener) throw new Error('TEST_EXPECTED_OWNER_NOTIFICATION')
      listener(lateRunning)
      await expect(runtime.execute(({ session }) => session.complete(draftTask(composed), { invocationNonce: 'prose' })))
        .resolves.toMatchObject({ status: 'completed', content: '正文。' })
      expect(shown.mock.calls.map(([snapshot]) => ({ status: snapshot.status, text: snapshot.text }))).toEqual([
        { status: 'completed', text: outline }, { status: 'completed', text: '正文。' },
      ])
      expect(dispatch).toHaveBeenCalledTimes(2)
      expect(f.owner.read(run.handle).ledger?.physicalRequests).toBe(2)
    } finally { await runtime.close() }
  })
  it('requires and consumes its native artifact, then preserves the exact draft task across reopen', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: (request as { task: GenerationTask }).task.purpose === DRAFT_SHORT_OUTLINE_PURPOSE ? outline : '正文。' })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    const run = f.owner.begin({ ...f.begin, materialDecision: decision })
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'skip', task: draftTask(base) })).rejects.toThrow('GENERATION_DRAFT_SHORT_OUTLINE_REQUIRED')
    const planned = await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineTask })
    expect(planned.run.artifacts[0]).toMatchObject({ text: outline, compositionEligible: false })
    expect(() => f.owner.composeVisible(run.handle, [planned.run.artifacts[0]!.artifactId], textHash(outline), DRAFT_VISIBLE_TEXT_VERSION)).toThrow('GENERATION_COMPOSITION_SOURCE_INVALID')
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'omit', task: draftTask(base) })).rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
    await f.owner.execute({ handle: run.handle, invocationNonce: 'draft', task: draftTask(composed) })
    const owner = f.reopen()
    const resumed = await owner.resume(run.handle)
    expect(owner.readContext(resumed.handle).draftShortOutline).toMatchObject({ completedOutput: outline, promptHash: textHash(outlinePrompt), initialDraftTask: draftTask(composed) })
    await expect(owner.execute({ handle: resumed.handle, invocationNonce: 'replan', task: outlineTask })).rejects.toThrow('GENERATION_DRAFT_SHORT_OUTLINE_ALREADY_ATTEMPTED')
    await expect(owner.execute({ handle: resumed.handle, invocationNonce: 'replace', task: draftTask(composed + '改目标') })).rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
  it.each(['length', 'error', 'empty'] as const)('never admits prose or resends a failed outline: %s', async failure => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      if (failure !== 'empty') options.onVisible({ kind: 'delta', text: '未完成的细纲' })
      return { finishReason: failure === 'empty' ? 'stop' : failure, usage: null }
    })
    const f = fixture(dispatch)
    const run = f.owner.begin({ ...f.begin, materialDecision: decision })
    await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineTask })
    const owner = f.reopen()
    const resumed = await owner.resume(run.handle)
    expect(owner.readContext(resumed.handle).draftShortOutline?.completedOutput).toBeNull()
    await expect(owner.execute({ handle: resumed.handle, invocationNonce: 'prose', task: draftTask(composed) })).rejects.toThrow('GENERATION_DRAFT_SHORT_OUTLINE_REQUIRED')
    await expect(owner.execute({ handle: resumed.handle, invocationNonce: 'again', task: outlineTask })).rejects.toThrow('GENERATION_DRAFT_SHORT_OUTLINE_ALREADY_ATTEMPTED')
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
  it('reuses the completed outline after a crash before prose without a second outline request', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: (request as { task: GenerationTask }).task.purpose === DRAFT_SHORT_OUTLINE_PURPOSE ? outline : '正文。' })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    const run = f.owner.begin({ ...f.begin, materialDecision: decision })
    const planned = await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineTask })
    const owner = f.reopen(), resumed = await owner.resume(run.handle)
    expect(owner.readContext(resumed.handle).draftShortOutline).toEqual({ artifactIds: [planned.run.artifacts[0]!.artifactId], completedOutput: outline, promptHash: textHash(outlinePrompt), retry: { kind: 'unavailable' } })
    const drafted = await owner.execute({ handle: resumed.handle, invocationNonce: 'prose', task: draftTask(composed) })
    expect(drafted.run.ledger?.physicalRequests).toBe(2)
    expect(drafted.run.handle.rootActionId).toBe(run.handle.rootActionId)
  })
})

it('applies the current project strategy through the main owner while keeping model override and source freeze', async () => {
  const reasoning: unknown[] = []
  const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
    reasoning.push((request as { plan: { options: { reasoning?: unknown } } }).plan.options.reasoning)
    options.onVisible({ kind: 'delta', text: '合成正文。' })
    return { finishReason: 'stop', usage: null }
  })
  const f = fixture(dispatch)
  Object.assign(f.model, { provider: 'deepseek', modelName: 'deepseek-v4-flash', baseUrl: 'https://api.deepseek.com', reasoningOverride: 'auto' })
  const generate = async (nonce: string) => {
    const run = f.owner.begin({ ...f.begin, uiActionNonce: nonce })
    await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: { ...task, reasoningStage: 'drafting' } })
  }

  await generate('strategy-auto')
  expect(reasoning.at(-1)).toEqual({ adapter: 'deepseek-v4-thinking', thinking: 'enabled', reasoningEffort: 'low' })

  f.db.prepare("UPDATE project_core SET creative_strategy='fluent-drafting' WHERE id='main'").run()
  await generate('strategy-fluent')
  expect(reasoning.at(-1)).toEqual({ adapter: 'deepseek-v4-thinking', thinking: 'disabled' })

  f.model.reasoningOverride = 'high'
  await generate('strategy-override')
  expect(reasoning.at(-1)).toEqual({ adapter: 'deepseek-v4-thinking', thinking: 'enabled', reasoningEffort: 'high' })

  const oldRun = f.owner.begin({ ...f.begin, uiActionNonce: 'strategy-stale' })
  f.db.prepare("UPDATE project_core SET creative_strategy='auto' WHERE id='main'").run()
  await expect(f.owner.execute({ handle: oldRun.handle, invocationNonce: 'strategy-stale', task: { ...task, reasoningStage: 'drafting' } }))
    .rejects.toThrow('GENERATION_SOURCE_CHANGED')
  expect(dispatch).toHaveBeenCalledTimes(3)
})

describe('S07 durable task budget diagnostics', () => {
  it('returns the stored artifact identity for a failed attempt with no text', async () => {
    const f = fixture(async () => { throw new Error('GENERATION_PROVIDER_FAILED') })
    const { handle } = f.owner.begin(f.begin)
    const { outcome, run } = await f.owner.execute({ handle, invocationNonce: 'empty-failure', task })
    expect(outcome).toMatchObject({ status: 'incomplete', content: '', finishReason: 'error' })
    expect(run.artifacts).toHaveLength(1)
    const { artifactId, attemptId, revision, textHash: hash } = run.artifacts[0]!
    expect(run.artifacts[0]).toMatchObject({ text: '', revision: 0, textHash: textHash('') })
    expect(outcome.receipt.visibleArtifact).toEqual({ artifactId, attemptId, revision, textHash: hash })
  })
  it('projects only the durable safe provider failure code into the renderer receipt', async () => {
    const f = fixture(async () => { throw new Error('GENERATION_PROVIDER_FAILED') })
    const run = f.owner.begin(f.begin)
    const saved = await f.owner.execute({ handle: run.handle, invocationNonce: 'provider-failure-code', task })
    expect(saved.outcome.receipt).toMatchObject({ failureCode: 'GENERATION_PROVIDER_FAILED' })
    expect(JSON.stringify(saved.outcome)).not.toContain('synthetic-private-key')
  })
  it('records an OpenAI request rejected by the network as a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed',
      { cause: Object.assign(new Error('connect ENETUNREACH 203.0.113.1:443'), { code: 'ENETUNREACH' }) })))
    const f = fixture()
    const run = f.owner.begin(f.begin)
    const saved = await f.owner.execute({ handle: run.handle, invocationNonce: 'openai-offline', task })
    expect(saved.outcome.receipt).toMatchObject({ failureCode: 'NETWORK_ERROR' })
    expect(saved.run.budgetDiagnostics![0]).toMatchObject({ failureCode: 'NETWORK_ERROR' })
  })
  it('records a provider context-length rejection under its own failure code', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(contextLengthSamples.deepseek), { status: 400, headers: { 'Content-Type': 'application/json' } })))
    const f = fixture()
    const run = f.owner.begin(f.begin)
    const saved = await f.owner.execute({ handle: run.handle, invocationNonce: 'context-length', task })
    expect(saved.outcome).toMatchObject({ status: 'incomplete', finishReason: 'error', receipt: { failureCode: 'GENERATION_CONTEXT_LENGTH_EXCEEDED' } })
    expect(saved.run.budgetDiagnostics![0]).toMatchObject({ runId: run.handle.runId, failureCode: 'GENERATION_CONTEXT_LENGTH_EXCEEDED', actualState: 'unknown' })
  })
  it('counts one attempt and only the successful usage when a relay makes the provider swap its output field', async () => {
    const fetch = syntheticStream()
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
      type: 'invalid_request_error', param: 'max_tokens', code: 'unsupported_parameter' } }), { status: 400 }) as never)
    const f = fixture()
    f.model.baseUrl = 'https://relay.example/v1'
    const run = f.owner.begin(f.begin)
    const saved = await f.owner.execute({ handle: run.handle, invocationNonce: 'relay-output-field', task })
    expect(saved.outcome).toMatchObject({ status: 'completed', finishReason: 'stop' })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(saved.run.ledger).toMatchObject({ physicalRequests: 1 })
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(1)
    expect(f.db.prepare('SELECT prompt_tokens AS input, completion_tokens AS output, total_tokens AS total FROM llm_calls').all())
      .toEqual([{ input: 50, output: 12, total: 62 }])
  })
  it.each([
    ['separately-billed', 60],
    ['included-in-completion', 890],
  ] as const)('records the output of a %s reasoning call including its reasoning tokens', async (accounting, completionTokens) => {
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: '正文' })
      return { finishReason: 'stop', usage: { promptTokens: 20, completionTokens, totalTokens: 910, reasoningTokens: 830,
        accounting, totalIncludesReasoning: true, trusted: true } }
    })
    const run = f.owner.begin(f.begin)
    await f.owner.execute({ handle: run.handle, invocationNonce: `reasoning-call-${accounting}`, task })
    expect(f.db.prepare('SELECT prompt_tokens AS input, completion_tokens AS output, total_tokens AS total FROM llm_calls').all())
      .toEqual([{ input: 20, output: 890, total: 910 }])
  })
  it('records an unknown output when the reported reasoning tokens are not a number', async () => {
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: '正文' })
      return { finishReason: 'stop', usage: { promptTokens: 20, completionTokens: 60, totalTokens: 910, reasoningTokens: '830' as unknown as number,
        accounting: 'separately-billed', totalIncludesReasoning: true, trusted: true } }
    })
    const run = f.owner.begin(f.begin)
    await f.owner.execute({ handle: run.handle, invocationNonce: 'reasoning-call-invalid', task })
    expect(f.db.prepare('SELECT completion_tokens AS output FROM llm_calls').all()).toEqual([{ output: null }])
  })
  it('keeps a network failure category after reopening without storing provider text', async () => {
    const f = fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: '已收到的正文' })
      throw new Error('NETWORK_ERROR')
    })
    const run = f.owner.begin(f.begin)
    const saved = await f.owner.execute({ handle: run.handle, invocationNonce: 'network-proof', task })
    expect(saved.run.budgetDiagnostics![0]).toMatchObject({ failureCode: 'NETWORK_ERROR', actualState: 'unknown', actual: null })
    expect(saved.run.artifacts[0]).toMatchObject({ text: '已收到的正文', compositionEligible: false })
    expect(f.reopen().read(run.handle).budgetDiagnostics).toEqual(saved.run.budgetDiagnostics)
  })
  it.each([true, false])('stores the decision before dispatch and recovers actual/unknown accounting (trusted=%s)', async trusted => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      const row = f.db.prepare('SELECT attempt_json,usage_receipt_json FROM generation_attempts').get() as { attempt_json: string; usage_receipt_json: string }
      expect(JSON.parse(row.attempt_json).status).toBe('dispatch-marked')
      expect(JSON.parse(row.usage_receipt_json).budgetDecision).toMatchObject({ decision: 'ready', requestedQuantity: 400, policyVersion: 's07-task-budget-v1' })
      options.onVisible({ kind: 'delta', text: '完整保留的合成正文。' })
      return { finishReason: 'stop', usage: trusted ? { promptTokens: 100, completionTokens: 60, reasoningTokens: 20, totalTokens: 160,
        accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true } : null }
    })
    const f = fixture(dispatch, true)
    const run = f.owner.begin(f.begin)
    const input = { ...task, budgetDemand: { kind: 'draft-units' as const, writingLanguage: 'zh-CN' as const, requestedUnits: 400, segmentable: false } }
    const saved = await f.owner.execute({ handle: run.handle, invocationNonce: 'budget-proof', task: input })
    const diagnostic = saved.run.budgetDiagnostics![0]
    expect(diagnostic).toMatchObject({ plannerVersion: 's07-task-budget-v1', reservedTokens: 1048576, finishReason: 'stop',
      actualState: trusted ? 'settled' : 'unknown', actual: trusted ? { input: 100, completion: 60, reasoning: 20, total: 160 } : null })
    expect(saved.run.ledger?.tokenLiability).toBe(trusted ? 160 : 1048576)
    const restored = f.reopen().read(run.handle)
    expect(restored.budgetDiagnostics).toEqual(saved.run.budgetDiagnostics)
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
  it('lets the physical model capacity admit an indivisible target despite a larger semantic estimate', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => ({ finishReason: 'stop', usage: null })), f = fixture(dispatch, true)
    const run = f.owner.begin(f.begin)
    await f.owner.execute({ handle: run.handle, invocationNonce: 'physical-capacity', task: { ...task,
      budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 5000, segmentable: false } } })
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(new GenerationRunRepository(() => f.db).budget(run.handle.rootActionId).attempts[0].requestedOutputTokens).toBe(2048)
  })
})

describe('durable directory commit and remaining stage', () => {
  const directoryTask = { ...task, purpose: 'directory-batch', output: 'structured-data' as const }
  const authorInputs = [{ id: 'directory:pacing-guidance', text: '  前缓后急\r\n' }, { id: 'directory:author-config', text: '{"totalChapters":3}' }]
  function directoryFixture(operation = 'directory', chapters = 3) {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: '[{"chapterNumber":1,"title":"启程"}]' })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    const selection = { ...f.begin, chapterNumber: undefined, operation, selectedBlueprintChapterNumbers: Array.from({ length: chapters }, (_, index) => index + 1),
      authorInputs: operation === 'directory' ? authorInputs : [authorInputs[0],
        { id: 'directory:author-config', text: JSON.stringify({ totalChapters: chapters }) },
        { id: 'directory:requested-range', text: JSON.stringify({ mode: 'full', startChapter: 1, endChapter: chapters }) }], output: 'structured-data' as const }
    const run = chapters > 10 ? openAggregateRun(f, selection) : f.owner.begin(selection)
    const request = (operationId: string, startChapter: number, endChapter: number): BlueprintRangeCommitRequest => ({
      operationId, mode: 'replace-range', startChapter, endChapter,
      blueprints: Array.from({ length: endChapter - startChapter + 1 }, (_, index) => ({ chapterNumber: startChapter + index,
        title: '已生成章节', role: '推进', purpose: '寻找线索', keyEvents: '角色发现关键线索', characters: [], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '' })),
    })
    const commit = (owner: typeof f.owner, handle: typeof run.handle, input: BlueprintRangeCommitRequest, requestedRange: { startChapter: number; endChapter: number }) => f.db.transaction(() => {
      const receipt = BlueprintRepository.commitRange(input, () => owner.assertSourcesCurrent(handle, requestedRange))
      return owner.recordDirectoryCommit(handle, requestedRange, receipt)
    }).immediate()
    return { ...f, fixture: f, selection, run, dispatch, request, commit }
  }
  it('ADR-0030 跨记录认运行只看身份键：open_key 的操作不是蓝图目录的运行，清空蓝图时不按绑定认它、不退役', async () => {
    const f = directoryFixture('chapter-blueprint-directory'), range = { startChapter: 1, endChapter: 3 }
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'original', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('cleared-prefix', 1, 2), range)
    const [click, root] = JSON.parse(f.fixture.db.prepare('SELECT open_key FROM generation_runs WHERE run_id=?').pluck().get(f.run.handle.runId) as string) as [string, string]
    const parts = JSON.parse(click) as string[]
    parts[1] = 'directory'
    f.fixture.db.prepare('UPDATE generation_runs SET open_key=? WHERE run_id=?').run(JSON.stringify([JSON.stringify(parts), root]), f.run.handle.runId)
    f.fixture.reopen()
    BlueprintRepository.clearAll()
    expect(f.fixture.db.prepare('SELECT json_extract(binding_json,?) FROM generation_runs WHERE run_id=?').pluck().get('$."$blueprintRetirement"', f.run.handle.runId)).toBeNull()
  })
  it.each(['blueprint', 'project'] as const)('retires directory recovery through the %s clear while independent generation remains usable', async entry => {
    const f = directoryFixture('chapter-blueprint-directory'), range = { startChapter: 1, endChapter: 3 }
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'original', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('cleared-prefix', 1, 2), range)
    const repository = new GenerationRunRepository(() => f.fixture.db), original = repository.get(f.run.handle.runId)
    const tables = ['generation_roots', 'generation_attempts', 'generation_artifacts']
    const history = tables.map(table => f.fixture.db.prepare(`SELECT * FROM ${table}`).all())
    const clear = () => entry === 'blueprint' ? BlueprintRepository.clearAll() : ProjectClearRepository.clearGeneratedData({ blueprints: true })
    clear()
    expect(repository.get(f.run.handle.runId)).toEqual(original)
    tables.forEach((table, index) => expect(f.fixture.db.prepare(`SELECT * FROM ${table}`).all()).toEqual(history[index]))
    expect(f.owner.listDirectoryProgress()).toEqual({ progress: [], diagnostics: [{ runId: f.run.handle.runId, kind: 'retired', code: 'GENERATION_BLUEPRINTS_CLEARED' }] })
    expect(f.owner.readContext(f.run.handle)).toMatchObject({ blueprintRecovery: { draft: '[{"chapterNumber":1,"title":"启程"}]', writeState: 'unavailable', editRange: null, saved: null } })
    expect(f.owner.readContext(f.run.handle).planningContinuation).toBeUndefined()
    expect(() => f.owner.begin(f.selection)).toThrow('GENERATION_BLUEPRINTS_CLEARED')
    expect(() => f.owner.restart(f.run.handle, { ...f.selection, uiActionNonce: 'restart-cleared' })).toThrow('GENERATION_BLUEPRINTS_CLEARED')
    await expect(f.owner.resume(f.run.handle)).rejects.toThrow('GENERATION_BLUEPRINTS_CLEARED')
    expect(() => f.commit(f.owner, f.run.handle, f.request('cleared-prefix', 1, 2), range)).toThrow('GENERATION_BLUEPRINTS_CLEARED')
    const marked = f.fixture.db.prepare('SELECT * FROM generation_runs').all()
    clear()
    expect(f.fixture.db.prepare('SELECT * FROM generation_runs').all()).toEqual(marked)
    const next = f.owner.begin({ ...f.selection, uiActionNonce: 'independent' })
    expect(f.owner.readContext(next.handle).blueprintRecovery?.writeState).toBe('ready')
    await f.owner.execute({ handle: next.handle, invocationNonce: 'new', task: directoryTask })
    f.commit(f.owner, next.handle, f.request('new-directory', 1, 3), range)
    expect(f.owner.listDirectoryProgress().progress.map(item => item.operationId)).toEqual(['new-directory'])
    expect(f.dispatch).toHaveBeenCalledTimes(2)
  })
  it('rolls back retirement and all blueprint tables when deletion fails', async () => {
    const f = directoryFixture('chapter-blueprint-directory')
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'original', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('rollback-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    const tables = ['generation_runs', 'blueprints', 'blueprint_commit_operations', 'blueprint_character_sync_operations']
    const before = tables.map(table => f.fixture.db.prepare(`SELECT * FROM ${table}`).all())
    f.fixture.db.exec("CREATE TRIGGER reject_blueprint_clear BEFORE DELETE ON blueprints BEGIN SELECT RAISE(ABORT,'CLEAR_DISK_FAILURE'); END")
    expect(() => BlueprintRepository.clearAll()).toThrow('CLEAR_DISK_FAILURE')
    tables.forEach((table, index) => expect(f.fixture.db.prepare(`SELECT * FROM ${table}`).all()).toEqual(before[index]))
    expect(f.owner.listDirectoryProgress().progress).toHaveLength(1)
    f.fixture.db.exec('DROP TRIGGER reject_blueprint_clear')
  })
  it('keeps missing-commit history invalid after clear and rejects only its dependent continuation', async () => {
    const f = directoryFixture('chapter-blueprint-directory')
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'prefix', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('orphan-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    const child = f.owner.begin({ ...f.selection, uiActionNonce: 'same-root', continueDirectoryOperationId: 'orphan-prefix',
      authorInputs: f.selection.authorInputs.map(item => item.id === 'directory:requested-range' ? { ...item, text: '{"mode":"append","startChapter":3,"endChapter":3}' } : item) })
    f.fixture.db.prepare('DELETE FROM blueprint_commit_operations WHERE operation_id=?').run('orphan-prefix')
    const repository = new GenerationRunRepository(() => f.fixture.db)
    expect(repository.readBlueprintRecovery(child.handle.runId)).toMatchObject({ kind: 'invalid', diagnostic: { runId: child.handle.runId } })
    expect(f.owner.readContext(child.handle).blueprintRecovery?.writeState).toBe('unavailable')
    await expect(f.owner.execute({ handle: child.handle, invocationNonce: 'blocked', task: directoryTask })).rejects.toThrow('GENERATION_DIRECTORY_PROGRESS_INVALID')
    expect(() => repository.readDirectoryProgress('orphan-prefix')).toThrow('GENERATION_DIRECTORY_PROGRESS_INVALID')
    expect(repository.readDirectoryProgress('manual-operation')).toBeNull()
    const next = f.owner.begin({ ...f.selection, uiActionNonce: 'unrelated' })
    expect(() => f.owner.assertSourcesCurrent(next.handle, { startChapter: 1, endChapter: 3 })).not.toThrow()
    const before = f.fixture.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=?').all(f.run.handle.runId)
    BlueprintRepository.clearAll()
    expect(f.fixture.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=?').all(f.run.handle.runId)).toEqual(before)
    expect(f.fixture.db.prepare("SELECT json_type(binding_json,'$.\"$blueprintRetirement\"') AS marker FROM generation_runs WHERE run_id IN (?,?)").all(f.run.handle.runId, child.handle.runId)).toEqual([
      { marker: null }, { marker: null }])
    expect(repository.readBlueprintRecovery(f.run.handle.runId).kind).toBe('invalid')
    expect(repository.readBlueprintRecovery(child.handle.runId).kind).toBe('invalid')
  })
  it('classifies a valid parent and its unstarted same-root child before retiring either', async () => {
    const f = directoryFixture('chapter-blueprint-directory')
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'prefix', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('parent-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    const child = f.owner.begin({ ...f.selection, uiActionNonce: 'child', continueDirectoryOperationId: 'parent-prefix',
      authorInputs: f.selection.authorInputs.map(item => item.id === 'directory:requested-range' ? { ...item, text: '{"mode":"append","startChapter":3,"endChapter":3}' } : item) })
    BlueprintRepository.clearAll()
    expect(f.fixture.db.prepare("SELECT json_extract(binding_json,'$.\"$blueprintRetirement\"') AS marker FROM generation_runs").all())
      .toEqual([{ marker: 'blueprints-cleared' }, { marker: 'blueprints-cleared' }])
    const repository = new GenerationRunRepository(() => f.fixture.db), childRun = repository.get(child.handle.runId)
    expect(() => repository.replaceUnstartedBinding(childRun.runId, childRun.binding, childRun.binding)).toThrow('GENERATION_BLUEPRINTS_CLEARED')
    expect(() => repository.reserve(childRun.runId, 'reserved', textHash('request'), 1000, 128)).toThrow('GENERATION_BLUEPRINTS_CLEARED')
  })
  it.each(['reserved', 'dispatched'] as const)('handles a %s request when its blueprints are cleared', state => {
    const f = directoryFixture('chapter-blueprint-directory'), repository = new GenerationRunRepository(() => f.fixture.db)
    const receipt = repository.reserve(f.run.handle.runId, 'in-flight', textHash('request'), 1000, 128)
    if (state === 'dispatched') repository.markDispatched(receipt.attempt.attemptId)
    BlueprintRepository.clearAll()
    if (state === 'reserved') {
      expect(() => repository.markDispatched(receipt.attempt.attemptId)).toThrow('GENERATION_BLUEPRINTS_CLEARED')
      expect(repository.receipt(receipt.attempt.attemptId).attempt.status).toBe('reserved')
    } else {
      repository.snapshot(receipt.attempt.attemptId, 0, '清空前已派发的完整响应。')
      const settled = repository.settle(receipt.attempt.attemptId, { trusted: true, actualTokens: 42,
        policy: { estimatorVersion: 'test', safetyMarginTokens: 0, reasoning: 'included-in-completion', canBoundTotalLiability: true } }, 'stop')
      expect(settled.artifact?.text).toBe('清空前已派发的完整响应。')
      expect(settled.attempt).toMatchObject({ status: 'settled', actualTokens: 42, rootActionId: f.run.handle.rootActionId })
      expect(() => f.commit(f.owner, f.run.handle, f.request('late-response', 1, 3), { startChapter: 1, endChapter: 3 })).toThrow('GENERATION_BLUEPRINTS_CLEARED')
    }
    expect(() => repository.reserve(f.run.handle.runId, 'in-flight', textHash('request'), 1000, 128)).toThrow('GENERATION_BLUEPRINTS_CLEARED')
    expect(f.dispatch).not.toHaveBeenCalled()
  })
  it.each([null, true, 'other', {}])('keeps a noncanonical retirement marker invalid: %j', marker => {
    const f = directoryFixture('chapter-blueprint-directory'), repository = new GenerationRunRepository(() => f.fixture.db)
    f.fixture.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.\"$blueprintRetirement\"',json(?)) WHERE run_id=?").run(JSON.stringify(marker), f.run.handle.runId)
    const before = f.fixture.db.prepare('SELECT binding_json FROM generation_runs').pluck().get()
    expect(repository.readBlueprintRecovery(f.run.handle.runId).kind).toBe('invalid')
    BlueprintRepository.clearAll()
    expect(f.fixture.db.prepare('SELECT binding_json FROM generation_runs').pluck().get()).toBe(before)
    expect(() => f.owner.restart(f.run.handle, { ...f.selection, uiActionNonce: 'no-fallback' })).toThrow('GENERATION_DIRECTORY_PROGRESS_INVALID')
  })
  it('does not add retirement markers to portable frozen generation history', () => {
    const f = directoryFixture('chapter-blueprint-directory'), storage = path.join(f.root, CANONICAL_PROJECT_DIRECTORY)
    fs.mkdirSync(storage)
    fs.writeFileSync(path.join(storage, 'portable-runtime-freeze.json'), JSON.stringify({ version: 1,
      originProjectId: '00000000-0000-4000-8000-000000000000', snapshotGeneration: 'test', nonReplayable: true,
      requiresRuntimeFreezeGuard: true, avatarReferenceProjections: [], records: [{ projectionId: 'run-history', table: 'generation_runs',
        recordId: f.run.handle.runId, terminalState: 'paused', projection: {}, projectionHash: textHash('{}'),
        excludedFields: [], nonReplayable: true, originalReceiptVerified: false }] }))
    const before = f.fixture.db.prepare('SELECT * FROM generation_runs').all()
    vi.mocked(getCurrentProjectPath).mockReturnValue(f.root)
    try { BlueprintRepository.clearAll() } finally { vi.mocked(getCurrentProjectPath).mockReturnValue(null) }
    expect(f.fixture.db.prepare('SELECT * FROM generation_runs').all()).toEqual(before)
    expect(BlueprintRepository.getAll()).toEqual([])
  })
  it('keeps the original 50-chapter planning allowance after committing a prefix and reopening its remaining range', async () => {
    const f = directoryFixture('chapter-blueprint-directory', 50)
    new GenerationRunRepository(() => f.fixture.db).pause(f.run.handle.rootActionId)
    await f.owner.resume(f.run.handle)
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'prefix', task: directoryTask })
    const policy = new GenerationRunRepository(() => f.fixture.db).get(f.run.handle.runId).binding.sourceManifest.policy
    f.commit(f.owner, f.run.handle, f.request('planning-prefix', 1, 40), { startChapter: 1, endChapter: 50 })
    const reopened = f.reopen()
    const remaining = { ...f.selection, uiActionNonce: 'planning-remainder', continueDirectoryOperationId: 'planning-prefix',
      authorInputs: f.selection.authorInputs.map(input => input.id === 'directory:requested-range'
        ? { ...input, text: JSON.stringify({ mode: 'append', startChapter: 41, endChapter: 50 }) } : input) }
    const next = reopened.begin(remaining)
    expect(next.handle.rootActionId).toBe(f.run.handle.rootActionId)
    expect(next.ledger).toMatchObject({ physicalRequests: 1, policy: { maxPhysicalRequests: 141 } })
    expect(new GenerationRunRepository(() => f.fixture.db).get(next.handle.runId).binding.sourceManifest.policy).toEqual(policy)
    await reopened.execute({ handle: next.handle, invocationNonce: 'remainder', task: directoryTask })
    expect(f.dispatch).toHaveBeenCalledTimes(2)
    expect(f.fixture.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(1)
  })
  it('opens the default directory intent with explicitly empty pacing guidance', () => {
    const f = fixture()
    const run = f.owner.begin({ ...f.begin, operation: 'directory', output: 'structured-data', selectedBlueprintChapterNumbers: [1],
      authorInputs: [{ id: 'directory:pacing-guidance', text: '' }, { id: 'directory:author-config', text: '{"totalChapters":1}' }] })
    expect(run.ledger?.physicalRequests).toBe(0)
  })
  it('restores exact remaining work and raw author inputs after reopen without a new budget', async () => {
    const f = directoryFixture()
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'first', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('saved-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    const reopened = f.reopen()
    expect(reopened.listDirectoryProgress().progress).toMatchObject([{ operationId: 'saved-prefix', remainingRange: { startChapter: 3, endChapter: 3 }, authorInputs }])
    f.fixture.db.exec("UPDATE blueprints SET title='作者修订的已完成章' WHERE chapter_number=1")
    const selection = { ...f.selection, uiActionNonce: 'remaining', selectedBlueprintChapterNumbers: [3, 1, 2], continueDirectoryOperationId: 'saved-prefix' }
    expect(() => reopened.begin({ ...selection, selectedBlueprintChapterNumbers: [1, 2] })).toThrow('GENERATION_DIRECTORY_CONTINUATION_INVALID')
    expect(() => reopened.begin({ ...selection, authorInputs: [{ ...authorInputs[0], text: '另一份指导' }, authorInputs[1]] })).toThrow('GENERATION_DIRECTORY_AUTHOR_INPUT_CHANGED')
    const next = reopened.begin(selection)
    expect(next.handle).toMatchObject({ epoch: 'epoch-2', rootActionId: f.run.handle.rootActionId })
    expect(next.ledger?.physicalRequests).toBe(1)
    expect(reopened.begin(selection).handle).toEqual(next.handle)
    expect(() => reopened.begin({ ...selection, uiActionNonce: 'duplicate-stage' })).toThrow('GENERATION_DIRECTORY_CONTINUATION_EXISTS')
    expect(() => reopened.assertSourcesCurrent(next.handle, { startChapter: 1, endChapter: 3 })).toThrow('GENERATION_DIRECTORY_CONTINUATION_RANGE_CHANGED')
    await reopened.execute({ handle: next.handle, invocationNonce: 'remaining', task: directoryTask })
    const final = f.commit(reopened, next.handle, f.request('saved-rest', 3, 3), { startChapter: 3, endChapter: 3 })
    expect(final.remainingRange).toBeNull()
    expect(reopened.read(next.handle).ledger?.physicalRequests).toBe(2)
    expect(f.fixture.db.prepare('SELECT title FROM blueprints WHERE chapter_number=1').pluck().get()).toBe('作者修订的已完成章')
    expect(reopened.listDirectoryProgress().progress[0].continuationHandle).toEqual(next.handle)
    expect(f.dispatch).toHaveBeenCalledTimes(2)
  })
  it('rolls back formal rows and their operation when durable progress cannot be recorded', async () => {
    const f = directoryFixture()
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'first', task: directoryTask })
    f.fixture.db.exec("CREATE TRIGGER reject_progress BEFORE UPDATE OF usage_receipt_json ON generation_attempts BEGIN SELECT RAISE(ABORT,'PROGRESS_DISK_FAILURE'); END")
    expect(() => f.commit(f.owner, f.run.handle, f.request('atomic-prefix', 1, 2), { startChapter: 1, endChapter: 3 })).toThrow('PROGRESS_DISK_FAILURE')
    expect(f.fixture.db.prepare('SELECT title FROM blueprints WHERE chapter_number=1').pluck().get()).toBe('第一章')
    expect(f.fixture.db.prepare('SELECT COUNT(*) FROM blueprint_commit_operations').pluck().get()).toBe(0)
    expect(f.owner.listDirectoryProgress()).toEqual({ progress: [], diagnostics: [] })
    f.fixture.db.exec('DROP TRIGGER reject_progress')
    const saved = f.commit(f.owner, f.run.handle, f.request('atomic-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    f.fixture.db.exec("UPDATE blueprints SET title='作者后写' WHERE chapter_number=1")
    expect(f.commit(f.owner, f.run.handle, f.request('atomic-prefix', 1, 2), { startChapter: 1, endChapter: 3 })).toEqual(saved)
    expect(f.fixture.db.prepare('SELECT title FROM blueprints WHERE chapter_number=1').pluck().get()).toBe('作者后写')
  })
  it('retains exhausted request accounting when a saved prefix opens a remaining stage', async () => {
    const f = directoryFixture()
    for (let index = 0; index < MAIN_GENERATION_POLICY.budget.maxPhysicalRequests; index++)
      await f.owner.execute({ handle: f.run.handle, invocationNonce: `request-${index}`, task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('budget-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    const reopened = f.reopen()
    const next = reopened.begin({ ...f.selection, uiActionNonce: 'remaining', selectedBlueprintChapterNumbers: [3], continueDirectoryOperationId: 'budget-prefix' })
    expect(next.ledger?.physicalRequests).toBe(MAIN_GENERATION_POLICY.budget.maxPhysicalRequests)
    await expect(reopened.execute({ handle: next.handle, invocationNonce: 'over-budget', task: directoryTask })).rejects.toThrow(/BUDGET/)
    expect(f.dispatch).toHaveBeenCalledTimes(MAIN_GENERATION_POLICY.budget.maxPhysicalRequests)
    expect(f.fixture.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(1)
  })
  it('批准蓝图提案里的关系：时间线节点从提出它的那一章生效', async () => {
    const f = directoryFixture('chapter-blueprint-directory')
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'proposal', task: directoryTask })
    const request = f.request('hint-chapter', 1, 2)
    request.blueprints[1] = { ...request.blueprints[1], characters: ['林岚', '周砚'],
      newCharacterCandidates: [{ name: '林岚', role: 'supporting' }, { name: '周砚', role: 'supporting' }],
      relationshipHints: [{ from: '林岚', to: '周砚', relation: '同行' }] }
    f.commit(f.owner, f.run.handle, request, { startChapter: 1, endChapter: 3 })
    const operation = BlueprintRepository.getCommittedRangeOperation(request.operationId)!
    const batch = f.owner.characterProposals.stage({ kind: 'directory', operationId: operation.characterSyncOperation.operationId })
    f.owner.approveCharacterProposal({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'approve-hint',
      selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })),
      relationships: [{ sourceSelectionKey: '2:0', targetSelectionKey: '2:1', relation: '同行' }] })
    const node = f.db.prepare("SELECT value,effective_chapter,provenance_json FROM character_continuity_events WHERE aspect='relation'").get() as { value: string; effective_chapter: number; provenance_json: string }
    expect(node).toMatchObject({ value: '同行', effective_chapter: 2 })
    expect(JSON.parse(node.provenance_json)).toMatchObject({ kind: 'adopted', operationId: 'approve-hint' })
  })
  it('ADR-0030 蓝图提交的目录进度回执读不出：派生的角色提议没有生成出处，批准被拒绝，名单不变', async () => {
    const f = directoryFixture('chapter-blueprint-directory')
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'proposal', task: directoryTask })
    const request = f.request('sealed-progress', 1, 2)
    request.blueprints[1] = { ...request.blueprints[1], characters: ['林岚', '周砚'], newCharacterCandidates: [{ name: '周砚', role: 'supporting' }] }
    f.commit(f.owner, f.run.handle, request, { startChapter: 1, endChapter: 3 })
    const operation = BlueprintRepository.getCommittedRangeOperation(request.operationId)!
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    f.db.prepare("UPDATE generation_attempts SET usage_receipt_json='{坏' WHERE run_id=? AND json_type(usage_receipt_json,'$.directoryProgress') IS NOT NULL").run(f.run.handle.runId)
    const owner = f.reopen(), roster = () => f.fixture.db.prepare('SELECT name FROM characters ORDER BY name').pluck().all()
    const before = roster()
    const batch = owner.characterProposals.stage({ kind: 'directory', operationId: operation.characterSyncOperation.operationId })
    expect(batch.items).toHaveLength(1)
    expect(() => owner.approveCharacterProposal({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'approve-sealed',
      selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })), relationships: [] })).toThrow('CHARACTER_PROPOSAL_PROVENANCE_REQUIRED')
    expect(roster()).toEqual(before)
  })
  describe('蓝图提案的新角色进角色页的待处理建议', () => {
    async function newcomerProposal(candidates = true, beforeStage?: (db: ReturnType<typeof directoryFixture>['db']) => void) {
      const f = directoryFixture('chapter-blueprint-directory')
      const read = CharacterRosterRepository.read(f.db)
      commitAuthorCharacterRoster(f.db, { operationId: 'seed-heroine', schemaVersion: 1, intent: 'manual_edit', expectedRevision: read.revision,
        expectedIdentityRevision: read.identityRevision!, entries: [{ characterId: 'draft:00000000-0000-4000-8000-000000000001', name: '林岚', role: 'protagonist', gender: '', age: '', appearance: '',
          personality: '', background: '', abilities: '', motivation: '', relationships: [], arc: '', notes: '' }] }, { projectId: 'project', epoch: 'epoch-1' }, () => undefined)
      const run = f.owner.begin({ ...f.selection, uiActionNonce: 'newcomer' })
      await f.owner.execute({ handle: run.handle, invocationNonce: 'newcomer', task: directoryTask })
      const request = f.request('newcomer', 1, 2)
      request.blueprints[1] = { ...request.blueprints[1], characters: ['林岚', '雾灯人'],
        ...(candidates ? { newCharacterCandidates: [{ name: '雾灯人', role: 'supporting' as const }] } : {}),
        relationshipHints: [{ from: '雾灯人', to: '林岚', relation: '暗中守护' }] }
      f.commit(f.owner, run.handle, request, { startChapter: 1, endChapter: 3 })
      const operation = BlueprintRepository.getCommittedRangeOperation(request.operationId)!
      beforeStage?.(f.db)
      const batch = f.owner.characterProposals.stage({ kind: 'directory', operationId: operation.characterSyncOperation.operationId })
      const heroine = CharacterRosterRepository.read(f.db).entries.find(entry => entry.name === '林岚')!.characterId
      return { f, batch, heroine }
    }

    it('列出来，读得到，批准指向已有角色的关系：关系自提出它的第 2 章生效，建议随之消失', async () => {
      const { f, batch, heroine } = await newcomerProposal()
      expect(f.owner.characterProposals.listPendingFinalized()).toEqual([
        { proposalBatchId: batch.proposalBatchId, revision: batch.revision, blueprintChapters: { from: 2, to: 2 }, itemCount: 1 }])
      const pending = f.owner.characterProposals.readPendingFinalized(batch.proposalBatchId)
      expect(pending.items.map(item => [item.fields.name, item.relationships.map(relation => [relation.targetName, relation.relation])]))
        .toEqual([['雾灯人', [['林岚', '暗中守护']]]])
      f.owner.approveCharacterProposal({ proposalBatchId: pending.proposalBatchId, expectedRevision: pending.revision, operationId: 'adopt-newcomer',
        selections: [{ selectionKey: '2:0', action: 'create' }], relationships: [{ sourceSelectionKey: '2:0', targetCharacterId: heroine, relation: '暗中守护' }] })
      expect(f.db.prepare(`SELECT s.name AS source,r.target_character_id AS target,r.relation FROM character_relationships r
        JOIN characters s ON s.character_id=r.source_character_id`).all()).toEqual([{ source: '雾灯人', target: heroine, relation: '暗中守护' }])
      expect(f.db.prepare("SELECT value,effective_chapter AS chapter FROM character_continuity_events WHERE aspect='relation'").all()).toEqual([{ value: '暗中守护', chapter: 2 }])
      expect(f.owner.characterProposals.listPendingFinalized()).toEqual([])
    })

    it('拒绝后不再列出，名单不变', async () => {
      const { f, batch } = await newcomerProposal()
      f.owner.characterProposals.cancel({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision })
      expect(f.owner.characterProposals.listPendingFinalized()).toEqual([])
      expect(CharacterRosterRepository.read(f.db).entries.map(entry => entry.name)).toEqual(['林岚'])
    })

    it('没有新角色候选的蓝图不出建议', async () => {
      const { f } = await newcomerProposal(false)
      expect(f.owner.characterProposals.listPendingFinalized()).toEqual([])
    })

    it('作者改过提出它的那章蓝图后，接受必然失败，不再列出', async () => {
      const { f, batch } = await newcomerProposal()
      f.db.prepare("UPDATE blueprints SET title='作者改过' WHERE chapter_number=2").run()
      expect(() => f.owner.approveCharacterProposal({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'stale',
        selections: [{ selectionKey: '2:0', action: 'create' }] })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
      expect(f.owner.characterProposals.listPendingFinalized()).toEqual([])
    })

    it('登记前作者改了那章蓝图，仍按提交时的蓝图登记，但不列出、不能接受', async () => {
      const { f, batch } = await newcomerProposal(true, db => db.prepare("UPDATE blueprints SET purpose='作者改过' WHERE chapter_number=2").run())
      expect(batch.items.map(item => item.fields)).toEqual([{ name: '雾灯人', role: 'supporting' }])
      expect(f.db.prepare('SELECT purpose FROM blueprints WHERE chapter_number=2').pluck().get()).toBe('作者改过')
      expect(f.owner.characterProposals.listPendingFinalized()).toEqual([])
      expect(() => f.owner.approveCharacterProposal({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'stale-before-stage',
        selections: [{ selectionKey: '2:0', action: 'create' }] })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
    })

    it('列出后作者改了那章蓝图，再打开检查直接报来源已变，不给一份接受不了的提案', async () => {
      const { f, batch } = await newcomerProposal()
      expect(f.owner.characterProposals.listPendingFinalized()).toHaveLength(1)
      f.db.prepare("UPDATE blueprints SET title='作者改过' WHERE chapter_number=2").run()
      expect(() => f.owner.characterProposals.readPendingFinalized(batch.proposalBatchId)).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
    })

    it('作者改了名单（哪怕只是背景）后，接受同样失败，不再列出', async () => {
      const { f, batch } = await newcomerProposal()
      const read = CharacterRosterRepository.read(f.db)
      commitAuthorCharacterRoster(f.db, { operationId: 'edit-background', schemaVersion: 1, intent: 'manual_edit', expectedRevision: read.revision,
        expectedIdentityRevision: read.identityRevision!, entries: read.entries.map(entry => ({ ...entry, background: '改过' })) }, { projectId: 'project', epoch: 'epoch-1' }, () => undefined)
      const current = f.owner.characterProposals.read(batch.proposalBatchId)
      expect(() => f.owner.approveCharacterProposal({ proposalBatchId: current.proposalBatchId, expectedRevision: current.revision, operationId: 'after-roster-edit',
        selections: [{ selectionKey: '2:0', action: 'create' }] })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
      expect(f.owner.characterProposals.listPendingFinalized()).toEqual([])
    })
  })
  describe('蓝图提案同步的关系被作者改掉之后，第 12 章的预检', () => {
    const HINT = { from: '林晚', to: '沈舟', relation: '亲密同伴' }
    async function syncedRelation(finalizedThrough: number) {
      const f = directoryFixture('chapter-blueprint-directory', 12)
      new GenerationRunRepository(() => f.fixture.db).pause(f.run.handle.rootActionId)
      await f.owner.resume(f.run.handle)
      await f.owner.execute({ handle: f.run.handle, invocationNonce: 'proposal', task: directoryTask })
      const request = f.request('hint-chapter', 1, 12)
      request.blueprints[11] = { ...request.blueprints[11], characters: ['林晚', '沈舟'],
        newCharacterCandidates: [{ name: '林晚', role: 'supporting' }, { name: '沈舟', role: 'supporting' }], relationshipHints: [HINT] }
      f.commit(f.owner, f.run.handle, request, { startChapter: 1, endChapter: 12 })
      const operation = BlueprintRepository.getCommittedRangeOperation(request.operationId)!
      const batch = f.owner.characterProposals.stage({ kind: 'directory', operationId: operation.characterSyncOperation.operationId })
      f.owner.approveCharacterProposal({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'approve-hint',
        selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })),
        relationships: [{ sourceSelectionKey: '12:0', targetSelectionKey: '12:1', relation: HINT.relation }] })
      for (let chapter = 1; chapter <= finalizedThrough; chapter++) {
        f.db.prepare("INSERT INTO contents(id,body) VALUES(?,'')").run(chapter)
        f.db.prepare("INSERT INTO drafts_all(id,chapter_number,version,status,content_id) VALUES(?,?,1,'finalized',?)").run(chapter, chapter, chapter)
      }
      const editRoster = (change: (relations: { target: string; targetCharacterId?: string; relation: string }[]) => typeof relations, stateEffectiveChapter?: number) => {
        const read = CharacterRosterRepository.read(f.db), entries = structuredClone(read.entries)
        const owner = entries.find(entry => entry.name === HINT.from)!
        owner.relationships = change(owner.relationships)
        commitAuthorCharacterRoster(f.db, { operationId: 'author-edit', schemaVersion: 1, intent: 'manual_edit', expectedRevision: read.revision,
          expectedIdentityRevision: read.identityRevision!, entries, stateEffectiveChapter }, { projectId: 'project', epoch: 'epoch-1' }, () => undefined)
      }
      const preflight = () => {
        const row = BlueprintRepository.getByChapter(12)!
        return findBlueprintContinuityRisks([], { ...row, relationshipHints: BlueprintRepository.committedRelationshipHints([row])[12] }, [], readContinuityNodesWithCurrentNames(f.db))
      }
      const relationNodes = () => f.db.prepare("SELECT value,effective_chapter AS chapter FROM character_continuity_events WHERE aspect='relation' ORDER BY rowid").all()
      return { f, editRoster, preflight, relationNodes }
    }

    it('已定稿到第 7 章时把这一行改成决裂：决裂落在第 8 章，第 12 章要报', async () => {
      const { editRoster, preflight, relationNodes } = await syncedRelation(7)
      expect(preflight()).toEqual([])
      editRoster(relations => relations.map(relation => ({ ...relation, relation: '决裂' })))
      expect(relationNodes()).toEqual([{ value: '亲密同伴', chapter: 12 }, { value: '', chapter: 12 }, { value: '决裂', chapter: 8 }])
      expect(preflight()).toMatchObject([{ sourceChapter: 8, evidence: '决裂' }])
    })

    it('角色页选的章只管状态字段：已定稿到第 2 章时选第 8 章，关系仍从第 3 章起', async () => {
      const { editRoster, preflight, relationNodes } = await syncedRelation(2)
      editRoster(relations => relations.map(relation => ({ ...relation, relation: '决裂' })), 8)
      expect(relationNodes()).toEqual([{ value: '亲密同伴', chapter: 12 }, { value: '', chapter: 12 }, { value: '决裂', chapter: 3 }])
      expect(preflight()).toMatchObject([{ sourceChapter: 3, evidence: '决裂' }])
    })

    it('作者另写一条决裂、同步来的亲密同伴还在：这一对仍有不相反的关系，不报', async () => {
      const { editRoster, preflight } = await syncedRelation(7)
      editRoster(relations => [...relations, { ...relations[0], relation: '决裂' }])
      expect(preflight()).toEqual([])
    })
  })
  it.each(['author-edit', 'other-progress', 'own-progress', 'own-hash', 'own-handle'] as const)(
    'preserves directory proposal evidence while refusing invalid %s recovery', async fault => {
      const f = directoryFixture('chapter-blueprint-directory')
      await f.owner.execute({ handle: f.run.handle, invocationNonce: 'proposal', task: directoryTask })
      const request = f.request('proposal-prefix', 1, 1)
      request.blueprints[0] = { ...request.blueprints[0], characters: ['林岚'],
        newCharacterCandidates: [{ name: '林岚', role: 'supporting' }],
        relationshipHints: [{ from: '林岚', to: '周砚', relation: '同行' }] }
      f.commit(f.owner, f.run.handle, request, { startChapter: 1, endChapter: 3 })
      const operation = BlueprintRepository.getCommittedRangeOperation(request.operationId)!
      const batch = f.owner.characterProposals.stage({ kind: 'directory', operationId: operation.characterSyncOperation.operationId })
      const proposalRows = () => f.db.prepare('SELECT raw_value,source_hash FROM character_identity_proposals').all()
      const original = proposalRows(), evidence = f.owner.characterProposals.evidence(batch.proposalBatchId), repository = new GenerationRunRepository(() => f.db)
      const row = f.db.prepare("SELECT attempt_id,usage_receipt_json FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.directoryProgress.operationId')=?")
        .get(request.operationId) as { attempt_id: string; usage_receipt_json: string }
      if (fault === 'author-edit') {
        f.db.prepare('UPDATE generation_runs SET binding_json=json_set(binding_json,?,json(?)) WHERE run_id=?')
          .run('$."$runEffects".blueprintAuthorEdit', JSON.stringify({ kind: 'blueprint-author-edit' }), f.run.handle.runId)
      } else if (fault === 'other-progress') {
        const attempt = repository.reserve(f.run.handle.runId, 'other-progress', textHash('other-progress'), 1000, 128)
        repository.markDispatched(attempt.attempt.attemptId)
        repository.snapshot(attempt.attempt.attemptId, 0, '另一条合成响应。')
        repository.settle(attempt.attempt.attemptId, { trusted: true, actualTokens: 42,
          policy: { estimatorVersion: 'test', safetyMarginTokens: 0, reasoning: 'included-in-completion', canBoundTotalLiability: true } }, 'stop')
        const progress = { ...JSON.parse(row.usage_receipt_json).directoryProgress, operationId: 'missing-other-operation' }
        f.db.prepare("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.directoryProgress',json(?)) WHERE attempt_id=?")
          .run(JSON.stringify(progress), attempt.attempt.attemptId)
      } else {
        const field = fault === 'own-progress' ? 'requestedRange.endChapter' : fault === 'own-hash' ? 'payloadHash' : 'sourceHandle.projectId'
        const value = fault === 'own-progress' ? 3.5 : fault === 'own-hash' ? '0'.repeat(64) : 'other-project'
        f.db.prepare('UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,?,?) WHERE attempt_id=?')
          .run(`$.directoryProgress.${field}`, value, row.attempt_id)
      }
      const code = fault === 'author-edit' ? 'GENERATION_BLUEPRINT_AUTHOR_RECEIPT_INVALID' : 'GENERATION_DIRECTORY_PROGRESS_INVALID'
      expect(() => repository.readDirectoryProgress(request.operationId)).toThrow(code)
      if (fault === 'author-edit' || fault === 'other-progress') {
        expect(f.owner.characterProposals.read(batch.proposalBatchId)).toEqual(batch)
        expect(f.owner.characterProposals.evidence(batch.proposalBatchId)).toEqual(evidence)
      } else expect(() => f.owner.characterProposals.read(batch.proposalBatchId)).toThrow(code)
      expect(() => f.owner.approveCharacterProposal({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision,
        operationId: `approve-${fault}`, selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })) })).toThrow(code)
      expect(proposalRows()).toEqual(original)
      expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(0)
      expect(f.dispatch).toHaveBeenCalledTimes(1)
    },
  )
  it('#702 蓝图目录运行带上作者保存标记或退役标记，照常列进目录进度', async () => {
    const f = directoryFixture('chapter-blueprint-directory')
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'first', task: directoryTask })
    const mark = (path: string, value: string) => f.fixture.db.prepare(`UPDATE generation_runs SET binding_json=json_set(binding_json,?,json(?)) WHERE run_id=?`).run(path, value, f.run.handle.runId)
    mark('$."$runEffects"', JSON.stringify({ blueprintAuthorEdit: {} }))
    expect(f.owner.listDirectoryProgress()).toEqual({ progress: [], diagnostics: [{ runId: f.run.handle.runId, kind: 'invalid', code: 'GENERATION_BLUEPRINT_AUTHOR_RECEIPT_INVALID' }] })
    mark('$."$blueprintRetirement"', JSON.stringify('blueprints-cleared'))
    expect(f.owner.listDirectoryProgress()).toEqual({ progress: [], diagnostics: [{ runId: f.run.handle.runId, kind: 'retired', code: 'GENERATION_BLUEPRINTS_CLEARED' }] })
  })
  it('rejects invalid persisted progress instead of inferring a replacement range', async () => {
    const f = directoryFixture()
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'first', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('corrupt-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    f.fixture.db.exec("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.directoryProgress.requestedRange.endChapter',3.5)")
    expect(f.owner.listDirectoryProgress()).toMatchObject({ progress: [], diagnostics: [{ runId: f.run.handle.runId, kind: 'invalid', code: 'GENERATION_DIRECTORY_PROGRESS_INVALID' }] })
    expect(() => new GenerationRunRepository(() => f.fixture.db).assertBlueprintRecoveryWritable(f.run.handle.runId)).toThrow('GENERATION_DIRECTORY_PROGRESS_INVALID')
  })
  it('ADR-0030 进度回执的续跑句柄指向别的、已封存的根：只把这一条标成无效，目录进度列表照常', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = directoryFixture()
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'first', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('foreign-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    f.owner.begin({ ...f.selection, uiActionNonce: 'remaining', continueDirectoryOperationId: 'foreign-prefix' })
    const foreign = f.owner.begin({ ...f.fixture.begin, uiActionNonce: '别的根' })
    damageLedger(f.db, 'budget_json', foreign.handle)
    admitGenerationLedger(f.db)
    f.db.prepare(`UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.directoryProgress.continuationHandle.runId',?,
      '$.directoryProgress.continuationHandle.rootActionId',?) WHERE json_type(usage_receipt_json,'$.directoryProgress') IS NOT NULL`).run(foreign.handle.runId, foreign.handle.rootActionId)
    expect(f.owner.listDirectoryProgress().diagnostics).toContainEqual({ runId: f.run.handle.runId, kind: 'invalid', code: 'GENERATION_DIRECTORY_PROGRESS_INVALID' })
  })
  it.each(['sourceHandle.epoch', 'continuationHandle.epoch'])('rejects progress with missing %s before exposing a typed handle', async field => {
    const f = directoryFixture()
    await f.owner.execute({ handle: f.run.handle, invocationNonce: 'first', task: directoryTask })
    f.commit(f.owner, f.run.handle, f.request('identity-prefix', 1, 2), { startChapter: 1, endChapter: 3 })
    f.owner.begin({ ...f.selection, uiActionNonce: 'remaining', continueDirectoryOperationId: 'identity-prefix' })
    f.fixture.db.prepare('UPDATE generation_attempts SET usage_receipt_json=json_remove(usage_receipt_json,?)').run(`$.directoryProgress.${field}`)
    expect(f.owner.listDirectoryProgress()).toMatchObject({ progress: [], diagnostics: [{ runId: f.run.handle.runId, kind: 'invalid', code: 'GENERATION_DIRECTORY_PROGRESS_INVALID' }] })
    expect(() => new GenerationRunRepository(() => f.fixture.db).assertBlueprintRecoveryWritable(f.run.handle.runId)).toThrow('GENERATION_DIRECTORY_PROGRESS_INVALID')
  })
})

it.each(['', ' ', null, 7])('rejects malformed parent root %j before creating a fresh budget', parent => {
  const f = fixture();
  expect(() => f.owner.begin({ ...f.begin, parentRootActionId: parent as string })).toThrow('GENERATION_BEGIN_INVALID');
  expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(0);
});

describe('材料额度（ADR-0026）', () => {
  const profile = (over: Partial<ModelProfile>): ModelProfile => ({ id: 'm', name: '合成', provider: 'custom', protocol: 'openai', modelName: 'unknown-model',
    apiKey: 'synthetic-private-key', baseUrl: 'https://relay.example/v1', temperature: 0.7, maxTokens: 4_096, purposes: ['generation'], ...over } as ModelProfile)
  const receipt = (over: Partial<MaterialDecisionReceipt> = {}): MaterialDecisionReceipt => ({
    version: 1, verdict: 'admitted', promptHash: textHash(task.messages[0].content),
    capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 13 },
    coverage: { required: 1, included: 1, complete: true },
    included: [
      { sourceId: 'author:required', revision: 1, contentHash: 'a'.repeat(64), category: 'author', required: true, units: 12 },
      { sourceId: 'reference:0', revision: 1, contentHash: 'b'.repeat(64), category: 'reference', required: false, units: 1 },
    ],
    omitted: [], ...over })

  it('窗口未知时按 32,768 算，来源记默认，预留输出取实际发送值', () => {
    expect(resolveMaterialBudget(profile({}), 8_192)).toEqual({ inputTokens: 28_160, contextWindowTokens: 32_768, contextWindowSource: 'default',
      reservedOutputTokens: 4_096, safetyMarginTokens: MAIN_GENERATION_POLICY.safetyMarginTokens })
  })

  it('Ollama 取不到运行值时额度按 4,096 算，照常放行', () => {
    expect(resolveMaterialBudget(profile({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1', maxTokens: 1_024 }), 8_192))
      .toMatchObject({ contextWindowTokens: 4_096, contextWindowSource: 'default', inputTokens: 2_560 })
  })

  it('手填的窗口压过预设，拉取的窗口记拉取', () => {
    const preset = { provider: 'siliconflow' as const, modelName: 'deepseek-ai/DeepSeek-V4-Flash', baseUrl: 'https://api.siliconflow.cn/v1' }
    const presetWindow = resolveMaterialBudget(profile(preset), 8_192)
    expect(presetWindow.contextWindowSource).toBe('preset')
    expect(presetWindow.contextWindowTokens).toBeGreaterThan(32_768)
    expect(resolveMaterialBudget(profile({ ...preset, capabilities: { contextWindowTokens: 16_385 } as ModelProfile['capabilities'] }), 8_192))
      .toMatchObject({ contextWindowTokens: 16_385, contextWindowSource: 'manual' })
    expect(presetWindow.contextWindowTokens).not.toBe(64_000)
    expect(resolveMaterialBudget(profile({ ...preset, capabilities: { contextWindowTokens: 64_000 } as ModelProfile['capabilities'], capabilitySources: { contextWindowTokens: 'endpoint' } }), 8_192))
      .toMatchObject({ contextWindowTokens: 64_000, contextWindowSource: 'endpoint' })
  })

  it.each<[string, ModelProfile | null]>([
    ['已被删除', null],
    ['换成了别的窗口', { id: 'model', name: '换后', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1', apiKey: 'synthetic-private-key', baseUrl: 'https://api.openai.com/v1',
      temperature: 0.7, maxTokens: 2048, purposes: ['generation'], capabilities: { contextWindowTokens: 262_144, maxOutputTokens: 2048, reasoning: false, structuredOutput: false, usage: true } }],
  ])('写稿准备的额度取自建绑定时读到的模型：之后模型%s也不受影响', (_name, later) => {
    const f = fixture(), snapshot: GenerationKnowledgeSnapshot = { version: 1, state: 'empty', storageState: 'absent', query: '第一章', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] }
    let reads = 0
    f.modelSource.load = () => ++reads === 1 ? f.model : later
    const prepared = f.owner.prepareDraftContext({ chapterNumber: 1, modelId: f.model.id, promptKeys: ['first_chapter_draft'], skillStages: [], authorInputs: [], query: '第一章', selectedDraftIds: [] }, snapshot)
    expect(prepared.materialBudget).toMatchObject({ contextWindowTokens: 32_768 })
  })

  it('写稿准备核对档案依据的名册版本：落后就拒绝，相同或没读到名册时放行', () => {
    const f = fixture(), snapshot: GenerationKnowledgeSnapshot = { version: 1, state: 'empty', storageState: 'absent', query: '第一章', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] }
    const request = { chapterNumber: 1, modelId: f.model.id, promptKeys: ['first_chapter_draft'], skillStages: [], authorInputs: [], query: '第一章', selectedDraftIds: [] }
    const current = f.db.prepare("SELECT revision FROM character_roster_meta WHERE id='main'").pluck().get() as number
    expect(() => f.owner.prepareDraftContext({ ...request, characterRosterRevision: current - 1 }, snapshot)).toThrow('GENERATION_DRAFT_PREPARATION_CHANGED')
    expect(f.owner.prepareDraftContext({ ...request, characterRosterRevision: current }, snapshot).preparationId).toBeTruthy()
    expect(f.owner.prepareDraftContext(request, snapshot).preparationId).toBeTruthy()
  })

  it('窗口比预留还小时输入额度归零，不报错', () => {
    expect(resolveMaterialBudget(profile({ capabilities: { contextWindowTokens: 1_024 } as ModelProfile['capabilities'] }), 8_192).inputTokens).toBe(0)
  })

  it('恢复读到收据里冻结的额度，当前模型变了也不重算', () => {
    const f = fixture(), budget = { inputTokens: 11_777, contextWindowTokens: 16_385, contextWindowSource: 'manual', reservedOutputTokens: 4_096, safetyMarginTokens: 512 } as const
    const run = f.owner.begin({ ...f.begin, materialDecision: receipt({ budget }) })
    f.model.capabilities = { ...f.model.capabilities!, contextWindowTokens: 262_144 }
    expect(f.owner.readContext(run.handle).materialAdmission).toEqual({ kind: 'budget', budget })
  })

  it('旧收据没有额度时，恢复按收据记下的可选内容重现', () => {
    const f = fixture(), run = f.owner.begin({ ...f.begin, materialDecision: receipt() })
    expect(f.owner.readContext(run.handle).materialAdmission).toEqual({ kind: 'frozen', optionalContentHashes: ['b'.repeat(64)] })
  })

  it('写稿运行没有收据时不给额度', () => {
    const f = fixture(), run = f.owner.begin(f.begin)
    expect(f.owner.readContext(run.handle).materialAdmission).toBeUndefined()
  })
})

it('freezes a valid material decision into the run and rejects a malformed one before any budget', () => {
  const f = fixture()
  const decision: NonNullable<BeginGenerationRequest['materialDecision']> = {
    version: 1, verdict: 'admitted', promptHash: textHash(task.messages[0].content),
    capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 12 },
    coverage: { required: 1, included: 1, complete: true },
    included: [{ sourceId: 'author:required', revision: 1, contentHash: 'a'.repeat(64), category: 'author', required: true, units: 12 }],
    omitted: [],
  }
  const run = f.owner.begin({ ...f.begin, materialDecision: decision })
  const binding = JSON.parse(f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(run.handle.runId) as string) as {
    sourceManifest: Record<string, unknown>; fingerprint: { contextSnapshotHash: string }; contextSnapshotId: string
  }
  expect(binding.sourceManifest.materialDecision).toEqual(decision)
  expect(binding.sourceManifest.materialDecisionHash).toMatch(/^[a-f0-9]{64}$/)
  expect(binding.contextSnapshotId).toBe(`context:${binding.fingerprint.contextSnapshotHash}`)
  expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(1)
  expect(() => f.owner.begin({ ...f.begin, uiActionNonce: 'click:invalid',
    materialDecision: { ...decision, verdict: 'capacity-conflict' } as unknown as BeginGenerationRequest['materialDecision'] }))
    .toThrow('GENERATION_MATERIAL_DECISION_INVALID')
  expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(1)
});

it('rejects prompt substitution before the first material-bound request', async () => {
  const f = fixture()
  const prompt = '只审查当前正文。'
  const decision: NonNullable<BeginGenerationRequest['materialDecision']> = {
    version: 1, verdict: 'admitted', promptHash: textHash(prompt),
    capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 12 },
    coverage: { required: 1, included: 1, complete: true },
    included: [{ sourceId: 'author:required', revision: 1, contentHash: 'a'.repeat(64), category: 'author', required: true, units: 12 }],
    omitted: [],
  }
  const run = f.owner.begin({ ...f.begin, materialDecision: decision })
  await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'wrong-prompt', task: {
    purpose: 'chapter-draft', output: 'visible-text', messages: [{ role: 'user', content: '被替换的提示词' }],
  } })).rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
  expect(f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(0)
});

describe('pre-draft finalized reconciliation binding', () => {
  const basePrompt = '【本章执行卡（作者原文重列）】\n- 必需事件: 核查遇阻\n\n【本章篇幅合同】\n目标 900 字。'
  const reconcilePrompt = '你是连载小说的连续性编辑。只做对账。'
  const output = JSON.stringify({ finalState: ['林澄已撤回核查安排。'], events: [{ event: '核查遇阻', conflict: true, realization: '许可被驳回。' }] })
  const block = renderDraftReconciliationBlock('zh-CN', parseDraftReconciliation(output)!)
  const reconciledPrompt = basePrompt.replace('\n\n【本章篇幅合同】', `\n\n${block}\n\n【本章篇幅合同】`)
  const decision = (reconciliation = true): NonNullable<BeginGenerationRequest['materialDecision']> => ({
    version: 1, verdict: 'admitted', promptHash: textHash(basePrompt),
    ...(reconciliation ? { reconciliationPromptHash: textHash(reconcilePrompt) } : {}),
    capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 12 },
    coverage: { required: 1, included: 1, complete: true },
    included: [{ sourceId: 'author:required', revision: 1, contentHash: 'a'.repeat(64), category: 'author', required: true, units: 12 }],
    omitted: [],
  })
  const reconcileTask = (content = reconcilePrompt) => ({ purpose: DRAFT_RECONCILE_PURPOSE, output: 'visible-text' as const, messages: [{ role: 'user' as const, content }] })
  const draftTask = (content: string) => ({ purpose: 'chapter-draft', output: 'visible-text' as const, messages: [{ role: 'user' as const, content }] })
  const setup = (reconcileOutput = output) => {
    const f = fixture(async (request, options) => {
      options.onVisible({ kind: 'delta', text: (request as { task: { purpose: string } }).task.purpose === DRAFT_RECONCILE_PURPOSE ? reconcileOutput : '合成正文。' })
      return { finishReason: 'stop', usage: null }
    })
    return { f, run: f.owner.begin({ ...f.begin, materialDecision: decision() }) }
  }

  it('admits one reconciliation first and a draft prompt that differs only by the recomputed block', async () => {
    const { f, run } = setup()
    const reconciled = await f.owner.execute({ handle: run.handle, invocationNonce: 'reconcile', task: reconcileTask() })
    expect(reconciled.outcome.content).toBe(output)
    expect(reconciled.run.artifacts[0]).toMatchObject({ text: output, compositionEligible: false })
    expect(() => f.owner.composeVisible(run.handle, [reconciled.outcome.receipt.visibleArtifact.artifactId], textHash(output), DRAFT_VISIBLE_TEXT_VERSION))
      .toThrow('GENERATION_COMPOSITION_SOURCE_INVALID')
    expect(f.owner.readContext(run.handle).draftReconciliation).toEqual({
      artifactIds: [reconciled.outcome.receipt.visibleArtifact.artifactId], completedOutput: output })
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'smuggle', task: draftTask(`${reconciledPrompt}\n\n夹带内容`) }))
      .rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'reconcile-again', task: reconcileTask() }))
      .rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
    const drafted = await f.owner.execute({ handle: run.handle, invocationNonce: 'draft', task: draftTask(reconciledPrompt) })
    expect(drafted.outcome.content).toBe('合成正文。')
    expect(f.owner.readContext(run.handle).attemptedPurposes).toEqual([DRAFT_RECONCILE_PURPOSE, 'chapter-draft'])
    expect(f.owner.readContext(run.handle).draftReconciliation?.completedOutput).toBe(output)
  })

  it('does not offer the reconciliation to recovery when the first draft was sent without its block', async () => {
    const { f, run } = setup()
    await f.owner.execute({ handle: run.handle, invocationNonce: 'reconcile', task: reconcileTask() })
    expect(f.owner.readContext(run.handle).draftReconciliation?.completedOutput).toBe(output)
    await f.owner.execute({ handle: run.handle, invocationNonce: 'draft', task: draftTask(basePrompt) })
    expect(f.owner.readContext(run.handle).draftReconciliation).toMatchObject({ completedOutput: null })
  })

  it('still admits the unreconciled draft prompt when the reconciliation output is unusable', async () => {
    const { f, run } = setup('没有 JSON')
    await f.owner.execute({ handle: run.handle, invocationNonce: 'reconcile', task: reconcileTask() })
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'draft-with-block', task: draftTask(reconciledPrompt) }))
      .rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'draft', task: draftTask(basePrompt) })).resolves.toBeTruthy()
  })

  it('offers no recorded reconciliation when the reconcile attempt failed or ended unknown', async () => {
    const f = fixture(async (request, options) => {
      if ((request as { task: { purpose: string } }).task.purpose === DRAFT_RECONCILE_PURPOSE) {
        options.onVisible({ kind: 'delta', text: output })
        throw new Error('NETWORK_ERROR')
      }
      options.onVisible({ kind: 'delta', text: '合成正文。' })
      return { finishReason: 'stop', usage: null }
    })
    const run = f.owner.begin({ ...f.begin, materialDecision: decision() })
    const reconciled = await f.owner.execute({ handle: run.handle, invocationNonce: 'reconcile', task: reconcileTask() })
    expect(reconciled.outcome.receipt).toMatchObject({ failureCode: 'NETWORK_ERROR' })
    expect(reconciled.run.budgetDiagnostics![0]).toMatchObject({ actualState: 'unknown' })
    expect(f.owner.readContext(run.handle).draftReconciliation?.completedOutput).toBeNull()
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'draft-with-block', task: draftTask(reconciledPrompt) }))
      .rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'draft', task: draftTask(basePrompt) })).resolves.toBeTruthy()
  })

  it('rejects an unbound or substituted reconciliation before dispatch', async () => {
    const { f, run } = setup()
    await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'wrong', task: reconcileTask('其他内容') }))
      .rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
    const unbound = f.owner.begin({ ...f.begin, uiActionNonce: 'click:unbound', materialDecision: decision(false) })
    await expect(f.owner.execute({ handle: unbound.handle, invocationNonce: 'unbound', task: reconcileTask() }))
      .rejects.toThrow('GENERATION_MATERIAL_PROMPT_MISMATCH')
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_attempts').pluck().get()).toBe(0)
  })
})

it('freezes changed sources in a distinct child run without resetting the author action budget', async () => {
  const fetch = syntheticStream(), f = fixture();
  const first = f.owner.begin(f.begin);
  await f.owner.execute({ handle: first.handle, invocationNonce: 'first-stage', task });
  f.db.exec("UPDATE project_core SET premise='已完成并采用的故事前提'");
  const second = f.owner.begin({ ...f.begin, operation: 'worldbuilding', uiActionNonce: 'click:worldbuilding', parentRootActionId: first.handle.rootActionId });
  expect(second.handle.rootActionId).toBe(first.handle.rootActionId);
  expect(second.handle.runId).not.toBe(first.handle.runId);
  expect(second.ledger?.physicalRequests).toBe(1);
  const result = await f.owner.execute({ handle: second.handle, invocationNonce: 'second-stage', task });
  expect(result.run.ledger?.physicalRequests).toBe(2);
  expect(fetch).toHaveBeenCalledTimes(2);
  await expect(f.owner.execute({ handle: first.handle, invocationNonce: 'old-stage', task })).rejects.toThrow('GENERATION_SOURCE_CHANGED');
});
describe('explicit visible continuation composition', () => {
  it.each(['content_filter', 'unknown', 'error'])('keeps %s raw text readable but refuses an automatic continuation seed', async finishReason => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: '不能自动续写的原始前缀' }); return { finishReason, usage: null } })
    const run = f.owner.begin(f.begin)
    const result = await f.owner.execute({ handle: run.handle, invocationNonce: 'untrusted', task })
    expect(result.run.artifacts[0].text).toBe('不能自动续写的原始前缀')
    expect(result.run.artifacts[0].compositionEligible).toBe(false)
    expect(() => f.owner.composeVisible(run.handle, [result.outcome.receipt.visibleArtifact.artifactId], textHash(result.outcome.content))).toThrow('GENERATION_COMPOSITION_SOURCE_UNTRUSTED')
    expect(f.owner.readVisibleComposition(run.handle)).toBeNull()
  })
  function sequence(parts: string[]) {
    let index = 0
    return fixture(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: parts[index++] })
      return { finishReason: 'length', usage: null }
    })
  }
  it('records only explicit ordered artifacts and preserves raw bytes across reopen', async () => {
    const overlap = '这段已经完成的正文需要保留原始字节'.repeat(4)
    const f = sequence([`  序章${overlap}\n`, `${overlap}\n新的故事继续展开。`])
    const run = f.owner.begin({ ...f.begin, authorInputs: [{ id: 'step-guidance', text: '  保留中文原要求\n' }] })
    const first = await f.owner.execute({ handle: run.handle, invocationNonce: 'first', task })
    const firstId = first.outcome.receipt.visibleArtifact.artifactId
    expect(first.run.artifacts[0]).toMatchObject({ status: 'failed', compositionEligible: true })
    expect(f.owner.readVisibleComposition(run.handle)).toBeNull()
    const single = f.owner.composeVisible(run.handle, [firstId], textHash(first.outcome.content.trim()))
    expect(single.text).toBe(first.outcome.content.trim())
    expect(f.owner.read(run.handle).artifacts[0].text).toBe(`  序章${overlap}\n`)
    const second = await f.owner.execute({ handle: run.handle, invocationNonce: 'next', task })
    const secondId = second.outcome.receipt.visibleArtifact.artifactId
    expect(f.owner.readVisibleComposition(run.handle)?.artifactIds).toEqual([firstId])
    const expected = composeVisibleContinuation(single.text, second.outcome.content)
    const result = f.owner.composeVisible(run.handle, [firstId, secondId], textHash(expected))
    expect(result.text).toBe(`序章${overlap}\n\n新的故事继续展开。`)
    expect(result.sources.map(source => source.textHash)).toEqual([textHash(first.outcome.content), textHash(second.outcome.content)])
    const reopened = f.reopen()
    expect(reopened.readVisibleComposition(run.handle)).toMatchObject({ text: expected, artifactIds: [firstId, secondId], authorInputs: [{ id: 'step-guidance', text: '  保留中文原要求\n' }] })
    const resumed = await reopened.resume(run.handle)
    expect(reopened.readVisibleComposition(resumed.handle)?.text).toBe(expected)
    expect(resumed.ledger?.physicalRequests).toBe(2)
  })
  it('rejects wrong hash, foreign/reordered artifacts and regression while keeping source-drift candidates readable', async () => {
    const f = sequence(['第一段正文。', '第二段正文。', '别的动作候选。'])
    const run = f.owner.begin(f.begin)
    const first = await f.owner.execute({ handle: run.handle, invocationNonce: 'first', task })
    const a = first.outcome.receipt.visibleArtifact.artifactId
    expect(() => f.owner.composeVisible(run.handle, [a], textHash('伪造内容'))).toThrow('GENERATION_COMPOSITION_HASH_MISMATCH')
    f.owner.composeVisible(run.handle, [a], textHash(first.outcome.content))
    const second = await f.owner.execute({ handle: run.handle, invocationNonce: 'second', task })
    const b = second.outcome.receipt.visibleArtifact.artifactId
    expect(() => f.owner.composeVisible(run.handle, [b, a], textHash(''))).toThrow('GENERATION_COMPOSITION_SOURCE_INVALID')
    expect(() => f.owner.composeVisible(run.handle, [b], textHash(second.outcome.content))).toThrow('GENERATION_COMPOSITION_REGRESSION')
    const another = f.owner.begin({ ...f.begin, uiActionNonce: 'another' })
    const other = await f.owner.execute({ handle: another.handle, invocationNonce: 'third', task })
    expect(() => f.owner.composeVisible(run.handle, [a, other.outcome.receipt.visibleArtifact.artifactId], textHash(''))).toThrow('GENERATION_COMPOSITION_SOURCE_INVALID')
    f.db.exec("UPDATE project_core SET premise='作者刚修改的正式内容'")
    const candidate = composeVisibleContinuation(first.outcome.content, second.outcome.content)
    expect(f.owner.composeVisible(run.handle, [a, b], textHash(candidate)).text).toBe(candidate)
    expect(f.owner.readVisibleComposition(run.handle)).toMatchObject({ text: candidate, textHash: textHash(candidate), artifactIds: [a, b] })
    expect(() => f.owner.assertSourcesCurrent(run.handle)).toThrow('GENERATION_SOURCE_CHANGED')
    f.owner.cancel(run.handle)
    expect(() => f.owner.composeVisible(run.handle, [a, b], textHash(candidate))).toThrow('GENERATION_ACTION_CANCELLED')
  })
  it('refuses edited or discarded composition sources without hiding remaining raw candidates', async () => {
    const f = sequence(['合法候选正文。']), run = f.owner.begin(f.begin)
    const result = await f.owner.execute({ handle: run.handle, invocationNonce: 'first', task })
    const id = result.outcome.receipt.visibleArtifact.artifactId
    f.owner.composeVisible(run.handle, [id], textHash(result.outcome.content))
    f.owner.discardCandidate(run.handle, id)
    expect(() => f.owner.readVisibleComposition(run.handle)).toThrow('GENERATION_COMPOSITION_SOURCE_INVALID')
  })
})

it('freezes a purpose-specific output exception and rejects all undeclared changes', async () => {
  const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: '合成结构候选' }); return { finishReason: 'stop', usage: null } })
  const selection: BeginGenerationRequest = { ...f.begin, output: 'structured-data', outputOverrides: [{ purpose: 'generate-global-guidance-replacement', output: 'visible-text' }] }
  const run = f.owner.begin(selection)
  await f.owner.execute({ handle: run.handle, invocationNonce: 'structured', task: { ...task, output: 'structured-data' } })
  await f.owner.execute({ handle: run.handle, invocationNonce: 'rules', task: { ...task, purpose: 'generate-global-guidance-replacement' } })
  await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'undeclared', task })).rejects.toThrow('GENERATION_OUTPUT_CONTRACT_CHANGED')
  await expect(f.owner.execute({ handle: run.handle, invocationNonce: 'wrong-rule-output', task: { ...task, purpose: 'generate-global-guidance-replacement', output: 'structured-data' } })).rejects.toThrow('GENERATION_OUTPUT_CONTRACT_CHANGED')
  expect(f.owner.read(run.handle).ledger?.physicalRequests).toBe(2)
  expect(() => f.owner.begin({ ...selection, outputOverrides: [{ purpose: 'invalid purpose', output: 'visible-text' }] })).toThrow('GENERATION_OUTPUT_CONTRACT_INVALID')
})

describe('main generation owner with actual SQLite and provider adapter', () => {
  it('freezes default five chapters and 600 units, admits ten and 1000, and keeps a complete longer outline', async () => {
    const content = `## 第1章：完整情节\n${'完整行动与结果。'.repeat(200)}`
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: content }); return { finishReason: 'stop', usage: null } })
    const defaultSelection = outlineSelection(f, 20)
    defaultSelection.authorInputs = defaultSelection.authorInputs!.filter(item => item.id !== 'architecture:planning-intent')
    const defaultRun = f.owner.begin(defaultSelection)
    expect(defaultRun.plotOutline).toMatchObject({ range: { from: 1, to: 5 }, targetUnits: 600 })
    const selected = { ...outlineSelection(f, 10), uiActionNonce: 'ten' }
    selected.authorInputs!.push({ id: 'planning:target-units', text: '1000' })
    const run = f.owner.begin(selected)
    expect(run.plotOutline).toMatchObject({ range: { from: 1, to: 10 }, targetUnits: 1000 })
    await f.owner.execute({ handle: run.handle, invocationNonce: 'complete-long', task: outlineTask(run.plotOutline!) })
    acceptOutline(f.owner, run.handle)
    expect(f.owner.read(run.handle).plotOutline!.composition!.text).toBe(content)
    expect(() => f.owner.begin({ ...outlineSelection(f, 11), uiActionNonce: 'eleven' })).toThrow('GENERATION_PLANNING_RANGE_INVALID')
    expect(() => f.owner.begin({ ...selected, uiActionNonce: 'target-too-large', authorInputs: selected.authorInputs!.map(item => item.id === 'planning:target-units' ? { ...item, text: '1001' } : item) }))
      .toThrow('GENERATION_PLANNING_TARGET_INVALID')
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(2)
  })
  it.each([262144, 131072])('sends 43,699 bytes beside an author context of %i and records the full reservation', async contextWindowTokens => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => { options.onVisible({kind:'delta',text:'{"blueprints":[]}'}); return {finishReason:'stop',usage:null} })
    const f = fixture(dispatch)
    Object.assign(f.model, { baseUrl:'https://compatible.example/v1', modelName:'custom', maxTokens:65536,
      capabilities:{contextWindowTokens,maxOutputTokens:65536,reasoning:false,structuredOutput:true,usage:false} })
    const run = f.owner.begin({ ...f.begin, operation:'chapter-blueprint-directory', output:'structured-data', authorInputs:[
      {id:'directory:author-config',text:'{"totalChapters":1}'},{id:'directory:requested-range',text:'{"mode":"full","startChapter":1,"endChapter":1}'},
    ] })
    const request = {handle:run.handle,invocationNonce:'full-input',task:{purpose:'chapter-blueprint-directory',output:'structured-data' as const,
      reasoningStage:'planning' as const,messages:[{role:'user' as const,content:'x'.repeat(43699)}],
      budgetDemand:{kind:'structured-items' as const,requestedItems:1,writingLanguage:'zh-CN' as const}}}
    await f.owner.execute(request)
    expect(dispatch).toHaveBeenCalledTimes(1)
    const sent=dispatch.mock.calls[0][0] as {task:GenerationTask;plan:{requestedOutputTokens:number;reservedTokens:number;inputUpperBoundTokens:number}}
    expect(sent.task.messages.find(message=>message.role==='user')!.content).toBe(request.task.messages[0].content)
    expect(sent.plan.requestedOutputTokens).toBe(65536)
    expect(sent.plan.reservedTokens).toBe(sent.plan.inputUpperBoundTokens+65536+512)
    expect(new GenerationRunRepository(()=>f.db).budget(run.handle.rootActionId).attempts.map(attempt=>attempt.reservedTokens)).toEqual([sent.plan.reservedTokens])
  })
  it('runs old and new UNKNOWN roots to their 32-request brake with the same input, retaining all costs', async () => {
    const dispatch=vi.fn<GenerationRunServiceDependencies['dispatch']>(async()=>({finishReason:'stop',usage:null})), f=fixture(dispatch)
    Object.assign(f.model,{baseUrl:'https://compatible.example/v1',modelName:'unknown-custom',maxTokens:65536,capabilities:undefined})
    const sourceDeps={db:f.db,projectStorageRoot:path.join(f.root,'project'),globalDataRoot:path.join(f.root,'global'),
      readBuiltinPrompt:(key:string,language:'zh-CN'|'en-US')=>JSON.stringify(getBuiltinPromptTemplate(key,language)),readBuiltinSkill:readBuiltinWritingSkill}
    const binding=buildGenerationSourceBinding(sourceDeps,{...f.begin,projectId:'project',epoch:'epoch-1',
      modelReceipt:safeGenerationModelReceipt(createModelExecutionLeaseReceipt(f.model,{leaseId:'old',createdAt:0,expiresAt:1})),policy:MAIN_GENERATION_POLICY,outputContract:'visible-text'}).binding
    const repository=new GenerationRunRepository(()=>f.db), old=repository.open({...binding,operation:f.begin.operation,uiActionNonce:'old-root',
      frozenInputHash:textHash(JSON.stringify([binding.fingerprint,binding.contextSnapshotId,f.begin.output])),budget:MAIN_GENERATION_POLICY.budget})
    repository.pause(old.rootActionId)
    const oldRun=await f.owner.resume({projectId:'project',epoch:'epoch-1',rootActionId:old.rootActionId,runId:old.runId})
    const input={...task,messages:[{role:'user' as const,content:'x'.repeat(43699)}]}
    for(let index=0;index<32;index++) await f.owner.execute({handle:oldRun.handle,invocationNonce:`old-${index}`,task:input})
    await expect(f.owner.execute({handle:oldRun.handle,invocationNonce:'old-33',task:input})).rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
    expect(repository.budget(old.rootActionId).policy).toEqual(MAIN_GENERATION_POLICY.budget)
    const next=f.owner.begin({...f.begin,uiActionNonce:'new-root'})
    for(let index=0;index<32;index++) await f.owner.execute({handle:next.handle,invocationNonce:`new-${index}`,task:input})
    const budget=repository.budget(next.handle.rootActionId)
    expect(budget.policy.maxTokenLiability).toBe(32*2_097_152)
    expect(budget.attempts).toHaveLength(32)
    expect(budget.attempts.every(attempt=>attempt.status==='unknown'&&attempt.requestedOutputTokens===65536)).toBe(true)
    expect(budget.attempts.reduce((sum,attempt)=>sum+attempt.reservedTokens,0)).toBeGreaterThan(MAIN_GENERATION_POLICY.budget.maxTokenLiability)
    await expect(f.owner.execute({handle:next.handle,invocationNonce:'new-33',task:input})).rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
    expect(dispatch).toHaveBeenCalledTimes(64)
  })
  it('shows semantic 1712 and physical 16384 from the durable owner diagnostic with reservation 50410', async () => {
    const f = fixture(async () => ({ finishReason: 'length', usage: null }))
    Object.assign(f.model, { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', modelName: 'deepseek-flash',
      temperature: 0, maxTokens: 16384, reasoningOverride: 'high',
      reasoningMapping: { adapter: 'deepseek-v4-thinking', supportedEfforts: ['off', 'high'], providerValues: { off: 'disabled', high: 'high' } },
      capabilities: { contextWindowTokens: 1048576, maxOutputTokens: 393216, reasoning: true, structuredOutput: true, usage: true } })
    const run = f.owner.begin(f.begin)
    const receipt = await f.owner.execute({ handle: run.handle, invocationNonce: 'semantic-physical', task: {
      purpose: 'chapter-draft', output: 'visible-text', reasoningStage: 'planning',
      budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 500, segmentable: false },
      messages: [{ role: 'user', content: 'a'.repeat(33446) }],
    } })
    const diagnostic = receipt.run.budgetDiagnostics![0]!
    const stored = new GenerationRunRepository(() => f.db).receipt(diagnostic.attemptId)
    expect(stored.budgetDecision).toMatchObject({ requestedOutputTokens: 1712, reservedOutputTokens: 16384 })
    expect(stored.attempt).toMatchObject({ requestedOutputTokens: 16384, reservedTokens: 50410 })
    expect(formatGenerationBudgetDiagnostic(diagnostic, 'zh-CN')).toContain('语义输出估算 1,712，物理输出额度 16,384，总预留额度 50,410')
    expect(f.reopen().read(run.handle).budgetDiagnostics).toEqual(receipt.run.budgetDiagnostics)
  })
  it.each([16384, 32768, 65536])('honors the finite user output limit %i on a new planning root at the provider boundary', async maxTokens => {
    const fetch = syntheticStream(), f = fixture()
    Object.assign(f.model, { provider: 'deepseek', baseUrl: 'https://api.deepseek.com', modelName: 'deepseek-v4-flash',
      maxTokens, reasoningOverride: 'high',
      capabilities: { contextWindowTokens: 262144, maxOutputTokens: maxTokens, reasoning: true, structuredOutput: true, usage: true },
    } satisfies Partial<ModelProfile>)
    const run = f.owner.begin({ operation: 'chapter-blueprint-directory', uiActionNonce: 'planning-output-limit', modelId: f.model.id,
      selectedBlueprintChapterNumbers: [1], selectedDraftIds: [], selectedFinalizedDraftIds: [],
      promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data', authorInputs: [
        { id: 'directory:pacing-guidance', text: '' },
        { id: 'directory:author-config', text: '{"totalChapters":1,"wordsPerChapter":4000}' },
        { id: 'directory:requested-range', text: '{"mode":"full","startChapter":1,"endChapter":1}' },
      ] })
    const result = await f.owner.execute({ handle: run.handle, invocationNonce: 'blueprint', task: {
      purpose: 'chapter-blueprint-directory', output: 'structured-data', reasoningStage: 'planning',
      messages: [{ role: 'user', content: '为第1章生成完整蓝图，保留作者事实。' }],
      budgetDemand: { kind: 'structured-items', writingLanguage: 'zh-CN', requestedItems: 1 },
    } })
    expect(result.outcome.status).toBe('completed')
    expect(fetch).toHaveBeenCalledTimes(1)
    const wire: unknown = JSON.parse(String(fetch.mock.calls[0]![1].body))
    expect(wire).toMatchObject({ max_tokens: maxTokens })
    const attempt = new GenerationRunRepository(() => f.db).budget(run.handle.rootActionId).attempts[0]
    expect(attempt).toMatchObject({ status: 'settled', requestedOutputTokens: maxTokens })
  })
  it.each(['chapter-blueprint-directory', 'chapter-blueprint-directory:compact-single:chapter-1'])(
    'sends the planned native wire for %s and recovers its full LENGTH candidate without committing or redispatching', async purpose => {
      const fetch = syntheticStream(), f = fixture()
      const authorInputs = [
        { id: 'directory:pacing-guidance', text: '  前缓后急\r\n' },
        { id: 'directory:author-config', text: '{"totalChapters":1,"wordsPerChapter":4000}' },
        { id: 'directory:requested-range', text: '{"mode":"full","startChapter":1,"endChapter":1}' },
      ]
      const view = f.owner.begin({ operation: 'chapter-blueprint-directory', uiActionNonce: 'directory', modelId: f.model.id,
        selectedBlueprintChapterNumbers: [1], selectedDraftIds: [], selectedFinalizedDraftIds: [],
        promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], authorInputs, output: 'structured-data' })
      const prompt = '为第1章生成完整蓝图，保留作者事实；必须且只能返回 chapterNumber=1 的一项。'
      const directoryTask: GenerationTask = { purpose, output: 'structured-data', messages: [
        { role: 'system', content: '你是一位经验丰富的章节架构师。' }, { role: 'user', content: prompt },
        { role: 'system', content: planningTargetInstruction('blueprint', 600, 'zh-CN') },
      ], ...(purpose.includes(':compact-single:') ? { promptBudget: { limitUtf8Bytes: 32 * 1024,
        sections: [{ sectionName: 'target-chapter', messageIndex: 1, finalText: 'chapterNumber=1' }] } } : {}) }
      const repository = new GenerationRunRepository(() => f.db), frozen = repository.get(view.handle.runId)
      const budget = repository.budget(view.handle.rootActionId)
      const plan = buildMainGenerationPlan(f.model,
        frozen.binding.sourceManifest.modelReceipt as Parameters<typeof buildMainGenerationPlan>[1], directoryTask, budget)
      expect(plan.requestedOutputTokens).toBe(2048)
      expect(plan.reservedTokens).toBeLessThanOrEqual(budget.policy.maxTokenLiability - view.ledger!.tokenLiability)
      const candidate = ' \r\n{"blueprints":[{"chapterNumber":1,"title":"完整原始候选","keyEvents":"作者事实保留"}]}\n  '
      const formalBefore = BlueprintRepository.getAll(), databasePath = f.db.name
      fetch.mockImplementationOnce(async (_url, options) => {
        const body = JSON.parse(options.body as string)
        expect(body.messages).toEqual(directoryTask.messages)
        expect(body.max_completion_tokens).toBe(plan.requestedOutputTokens)
        expect(body.max_tokens).toBeUndefined()
        expect(repository.budget(view.handle.rootActionId).attempts[0]).toMatchObject({ status: 'dispatch-marked',
          requestedOutputTokens: body.max_completion_tokens, reservedTokens: plan.reservedTokens })
        return { ok: true, body: new ReadableStream({ start(controller) {
          const chunk = { choices: [{ delta: { content: candidate }, finish_reason: 'length' }] }
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\ndata: {"choices":[],"usage":{"prompt_tokens":50,"completion_tokens":12,"total_tokens":62}}\n\ndata: [DONE]\n\n`))
          controller.close()
        } }) }
      })
      const result = await f.owner.execute({ handle: view.handle, invocationNonce: 'directory-length', task: directoryTask })
      expect(result.outcome).toMatchObject({ status: 'incomplete', finishReason: 'length', content: candidate, receipt: { purpose } })
      const reference = result.outcome.receipt.visibleArtifact, durable = repository.receipt(reference.attemptId)
      expect(durable.run.runId).toBe(view.handle.runId)
      expect(durable.artifact).toMatchObject({ artifactId: reference.artifactId, attemptId: reference.attemptId,
        rootActionId: view.handle.rootActionId, text: candidate, textHash: textHash(candidate), fingerprint: frozen.binding.fingerprint })
      expect(result.run.artifacts[0]).toMatchObject({ artifactId: reference.artifactId, status: 'failed', text: candidate,
        revision: reference.revision, durableRevision: reference.revision })
      expect(result.run.budgetDiagnostics![0]).toMatchObject({ requestedOutputTokens: plan.requestedOutputTokens,
        reservedTokens: plan.reservedTokens, actualState: 'settled', finishReason: 'length', actual: { input: 50, completion: 12, total: 62 } })
      expect(result.run.ledger).toMatchObject({ physicalRequests: 1, tokenLiability: 62, policy: budget.policy })
      expect(f.owner.readVisibleComposition(view.handle)).toBeNull()
      expect(BlueprintRepository.getAll()).toEqual(formalBefore)
      expect(f.db.prepare('SELECT COUNT(*) FROM blueprint_commit_operations').pluck().get()).toBe(0)
      const reopened = f.reopen(), restored = reopened.read(view.handle)
      expect(f.db.name).toBe(databasePath)
      expect(restored.artifacts).toEqual(result.run.artifacts)
      expect(restored.budgetDiagnostics).toEqual(result.run.budgetDiagnostics)
      expect(reopened.readContext(view.handle)).toMatchObject({ attemptedPurposes: [purpose], authorInputs: [...authorInputs, { id: 'planning:target-units', text: '600' }] })
      const reopenedRepository = new GenerationRunRepository(() => f.db)
      expect(reopenedRepository.receipt(reference.attemptId).artifact).toEqual(durable.artifact)
      expect(reopenedRepository.get(view.handle.runId).binding.sourceRefs).toEqual(frozen.binding.sourceRefs)
      const resumed = await reopened.resume(view.handle)
      expect(resumed.handle).toMatchObject({ epoch: 'epoch-2', rootActionId: view.handle.rootActionId })
      expect(resumed.candidates).toEqual(result.run.candidates)
      expect(resumed.ledger).toMatchObject({ physicalRequests: 1, tokenLiability: result.run.ledger!.tokenLiability,
        policy: result.run.ledger!.policy })
      expect(reopened.readVisibleComposition(resumed.handle)).toBeNull()
      expect(reopened.listDirectoryProgress()).toEqual({ progress: [], diagnostics: [] })
      expect(BlueprintRepository.getAll()).toEqual(formalBefore)
      expect(f.db.prepare('SELECT COUNT(*) FROM blueprint_commit_operations').pluck().get()).toBe(0)
      expect(fetch).toHaveBeenCalledTimes(1)
    },
  )
  it('marks before sending, preserves exact visible text and replays one durable nonce without network', async () => {
    const reasoning: string[] = [], fetch = syntheticStream(), f = fixture(undefined, false, event => reasoning.push(event.text)), view = f.owner.begin(f.begin)
    fetch.mockImplementationOnce(async (...args) => {
      expect(JSON.parse(f.db.prepare('SELECT attempt_json FROM generation_attempts').pluck().get() as string).status).toBe('dispatch-marked')
      const body = JSON.parse((args[1] as RequestInit).body as string)
      expect(body.max_completion_tokens).toBe(2048)
      expect(body.max_tokens).toBeUndefined()
      return { ok: true, body: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"隐藏","content":" 正文\\n"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')); controller.close()
      } }) }
    })
    const result = await f.owner.execute({ handle: view.handle, invocationNonce: 'call', task })
    expect(result.outcome).toMatchObject({ status: 'completed', content: ' 正文\n' })
    expect(result.run.artifacts[0]).toMatchObject({ revision: 1, durableRevision: 1, status: 'completed' })
    expect(JSON.stringify(result)).not.toContain('synthetic-private-key')
    expect(JSON.stringify(result)).not.toContain('隐藏')
    expect(reasoning).toEqual(['隐藏'])
    expect(JSON.stringify(f.db.prepare('SELECT artifact_json FROM generation_artifacts').all())).not.toContain('隐藏')
    await f.owner.execute({ handle: view.handle, invocationNonce: 'call', task })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(f.owner.read(view.handle).ledger?.physicalRequests).toBe(1)
  })
  it('retains safe stream diagnostics through the owner, SQLite reopen and snapshot IPC without retry', async () => {
    const snapshots: import('../../../src/services/generation/generation-runtime').MainGenerationSnapshot[] = []
    const f = fixture(undefined, false, undefined, snapshot => snapshots.push(snapshot)), view = f.owner.begin(f.begin)
    let read = 0
    const fetch = vi.fn(async () => ({ ok: true, status: 200, body: { getReader: () => ({ read: async () => {
      if (read++ === 0) return { done: false, value: new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"private thought"}}]}\n\n') }
      throw new TypeError('secret endpoint', { cause: Object.assign(new Error('secret raw cause'), { code: 'UND_ERR_BODY_TIMEOUT' }) })
    } }) } }))
    vi.stubGlobal('fetch', fetch)
    const result = await f.owner.execute({ handle: view.handle, invocationNonce: 'timeout', task })
    expect(result.outcome).toMatchObject({ status: 'incomplete', content: '', receipt: { failureCode: 'NETWORK_ERROR',
      diagnostics: { phase: 'stream', endReason: 'failed', causeCode: 'UND_ERR_BODY_TIMEOUT', httpStatus: 200, reasoningEvents: 1, visibleEvents: 0 } } })
    expect(snapshots.some(snapshot => snapshot.text === '' && snapshot.diagnostics?.httpStatus === 200)).toBe(true)
    const stored = new GenerationRunRepository(() => f.db).receipt(result.outcome.receipt.visibleArtifact.attemptId)
    expect(stored.diagnostics).toEqual(result.outcome.receipt.diagnostics)
    expect(stored.attempt.status).toBe('unknown')
    expect(stored.attempt.actualTokens).toBeUndefined()
    expect(JSON.stringify(stored)).not.toMatch(/private thought|secret endpoint|secret raw cause/)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('ends an actively cancelled reasoning stream and releases its active clock without releasing unknown liability', async () => {
    const f = fixture(), view = f.owner.begin(f.begin)
    let started!: () => void
    const reading = new Promise<void>(resolve => { started = resolve })
    let reads = 0
    vi.stubGlobal('fetch', vi.fn(async (_url, request: RequestInit) => ({ ok: true, status: 200,
      body: { getReader: () => ({ read: async () => {
        if (reads++ === 0) return { done: false, value: new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\n') }
        started()
        return new Promise((_resolve, reject) => request.signal!.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true }))
      } }) } })))
    const pending = f.owner.execute({ handle: view.handle, invocationNonce: 'cancel-thinking', task })
    await reading
    f.owner.cancel(view.handle)
    const result = await pending
    expect(result.outcome).toMatchObject({ status: 'incomplete', content: '', receipt: { diagnostics: { endReason: 'cancelled', reasoningEvents: 1 } } })
    expect(result.run.ledger).toMatchObject({ physicalRequests: 1, tokenLiability: expect.any(Number) })
    expect(result.run.ledger!.tokenLiability).toBeGreaterThan(0)
    expect(f.db.prepare('SELECT active_since_ms FROM generation_roots').pluck().get()).toBeNull()
    expect(f.owner.read(view.handle).status).toBe('cancelled')
  })
  it('rejects changed author sources and renderer physical controls before reserving or sending', async () => {
    const dispatch = vi.fn(), f = fixture(dispatch), view = f.owner.begin(f.begin)
    f.db.exec("UPDATE project_core SET global_guidance='作者已修改'")
    await expect(f.owner.execute({ handle: view.handle, invocationNonce: 'call', task })).rejects.toThrow('GENERATION_SOURCE_CHANGED')
    await expect(f.owner.execute({ handle: view.handle, invocationNonce: 'call', task: { ...task, maxTokens: 999 } as never })).rejects.toThrow('GENERATION_SEMANTIC_TASK_INVALID')
    expect(dispatch).not.toHaveBeenCalled()
    expect(f.owner.read(view.handle).ledger?.physicalRequests).toBe(0)
  })
  it('joins an in-flight nonce even when conservative reservations have exhausted the root', async () => {
    const release: (() => void)[] = [], dispatch = vi.fn(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: '候选' })
      await new Promise<void>(resolve => release.push(resolve))
      return { usage: null, finishReason: 'stop' }
    })
    const f = fixture(dispatch, true), view = f.owner.begin(f.begin)
    const one = f.owner.execute({ handle: view.handle, invocationNonce: 'one', task })
    const two = f.owner.execute({ handle: view.handle, invocationNonce: 'two', task })
    const repeat = f.owner.execute({ handle: view.handle, invocationNonce: 'one', task })
    expect(f.owner.read(view.handle).ledger?.tokenLiability).toBe(2_097_152)
    release.forEach(resolve => resolve())
    const [a, , repeated] = await Promise.all([one, two, repeat])
    expect(repeated.run.artifacts[0].attemptId).toBe(a.run.artifacts[0].attemptId)
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
  it('returns copyable unsaved bytes separately and refuses close until explicit discard', async () => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: '未保存原文\r\n' }); return { usage: null, finishReason: 'stop' } })
    const view = f.owner.begin(f.begin)
    f.db.exec("CREATE TRIGGER reject_snapshot BEFORE UPDATE OF artifact_json ON generation_artifacts BEGIN SELECT RAISE(FAIL,'synthetic disk failure'); END")
    const result = await f.owner.execute({ handle: view.handle, invocationNonce: 'call', task })
    expect(result.outcome.status).toBe('incomplete')
    expect(result.run.artifacts[0].text).toBe('')
    expect(result.run.unsavedTails?.[0].text).toBe('未保存原文\r\n')
    expect(f.owner.read(view.handle).unsavedTails?.[0].text).toBe('未保存原文\r\n')
    expect(() => f.owner.suspendForProjectClose()).toThrow('GENERATION_UNSAVED_TAIL_PRESENT')
    f.owner.discardCandidate(view.handle, result.run.artifacts[0].artifactId)
    expect(() => f.owner.suspendForProjectClose()).not.toThrow()
  })
  it('rejects changed legacy DeepSeek capability receipts and preserves unknown work through explicit restart', async () => {
    const resolveCapabilities = providerPresets.resolveModelProfileCapabilities
    const legacyCapabilities = vi.spyOn(providerPresets, 'resolveModelProfileCapabilities').mockImplementation(profile =>
      profile.baseUrl === 'https://api.deepseek.com/v1' ? undefined : resolveCapabilities(profile))
    cleanups.push(() => legacyCapabilities.mockRestore())
    const prefix = '  旧运行已收到的正文前缀。\r\n'
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: prefix }); return { usage: null, finishReason: 'length' }
    })
    const f = fixture(dispatch)
    Object.assign(f.model, { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', modelName: 'deepseek-v4-flash' })
    const identityOptions = { leaseId: 'fixture', createdAt: 0, expiresAt: 1 }
    const oldReceipt = createModelExecutionLeaseReceipt(f.model, identityOptions)
    expect(oldReceipt.capabilityEvidence).toMatchObject({ structuredOutput: null, source: { featureFlags: 'unknown' } })
    const view = f.owner.begin(f.begin)
    let repository = new GenerationRunRepository(() => f.db)
    const frozen = repository.get(view.handle.runId).binding
    const generated = await f.owner.execute({ handle: view.handle, invocationNonce: 'legacy-prefix', task })
    const artifact = repository.receipt(generated.outcome.receipt.visibleArtifact.attemptId)
    expect(artifact.attempt.status).toBe('unknown')
    expect(artifact.artifact).toMatchObject({ text: prefix, textHash: textHash(prefix) })
    const liability = generated.run.ledger!.tokenLiability
    expect(liability).toBeGreaterThan(0)

    legacyCapabilities.mockRestore()
    const currentReceipt = createModelExecutionLeaseReceipt(f.model, identityOptions)
    expect(currentReceipt).toMatchObject({ modelRevision: oldReceipt.modelRevision,
      endpointFingerprint: oldReceipt.endpointFingerprint,
      capabilityEvidence: { subjectFingerprint: oldReceipt.capabilityEvidence.subjectFingerprint,
        structuredOutput: true, source: { featureFlags: 'verified-provider-preset' } } })
    await expect(f.owner.execute({ handle: view.handle, invocationNonce: 'changed-capability', task })).rejects.toThrow('GENERATION_SOURCE_CHANGED')
    const reopened = f.reopen()
    await expect(reopened.resume(view.handle)).rejects.toThrow('GENERATION_RECOVERY_UNAUTHORIZED')
    repository = new GenerationRunRepository(() => f.db)
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(1)
    expect(repository.budget(view.handle.rootActionId).attempts).toEqual([artifact.attempt])
    expect(repository.get(view.handle.runId).binding).toEqual(frozen)
    expect(repository.receipt(artifact.attempt.attemptId).artifact).toEqual(artifact.artifact)
    expect(reopened.read(view.handle).ledger).toMatchObject({ physicalRequests: 1, tokenLiability: liability })

    const restarted = reopened.restart(view.handle, { ...f.begin, uiActionNonce: 'explicit-new-action' })
    expect(restarted.handle.rootActionId).not.toBe(view.handle.rootActionId)
    expect(restarted.handle.runId).not.toBe(view.handle.runId)
    expect(restarted.ledger).toMatchObject({ physicalRequests: 0, tokenLiability: 0 })
    expect(repository.get(restarted.handle.runId).binding.sourceManifest.modelReceipt).toMatchObject({
      capabilityEvidence: { structuredOutput: true, source: { featureFlags: 'verified-provider-preset' } },
    })
    expect(repository.get(restarted.handle.runId).binding.fingerprint.modelLeaseRevision).not.toBe(frozen.fingerprint.modelLeaseRevision)
    expect(reopened.read(view.handle)).toMatchObject({ status: 'cancelled', ledger: { physicalRequests: 1, tokenLiability: liability } })
    expect(repository.get(view.handle.runId).binding).toEqual(frozen)
    expect(repository.budget(view.handle.rootActionId).attempts).toEqual([artifact.attempt])
    expect(repository.receipt(artifact.attempt.attemptId).artifact).toEqual(artifact.artifact)
    await reopened.execute({ handle: restarted.handle, invocationNonce: 'new-action-call', task })
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(2)
  })
  it.each(['openai', 'deepseek'])('reopens a real database with unchanged %s capabilities without rewriting old candidate identity', async (provider) => {
    const dispatch = vi.fn(async (_request, options) => { options.onVisible({ kind: 'delta', text: '候选' }); return { usage: null, finishReason: 'stop' } })
    const f = fixture(dispatch)
    if (provider === 'deepseek') Object.assign(f.model, { provider, baseUrl: 'https://api.deepseek.com', modelName: 'deepseek-v4-flash' })
    const view = f.owner.begin(f.begin)
    await f.owner.execute({ handle: view.handle, invocationNonce: 'call', task })
    const reopened = f.reopen(), old = reopened.read(view.handle)
    expect(old.nonReplayable).toBe(true)
    await expect(reopened.execute({ handle: view.handle, invocationNonce: 'again', task })).rejects.toThrow('GENERATION_EPOCH_STALE')
    const resumed = await reopened.resume(view.handle)
    expect(resumed.handle.epoch).toBe('epoch-2')
    expect(resumed.handle.rootActionId).toBe(view.handle.rootActionId)
    expect(resumed.artifacts).toHaveLength(0)
    expect(resumed.candidates?.[0].epoch).toBe('epoch-1')
    await reopened.execute({ handle: resumed.handle, invocationNonce: 'new-call', task })
    expect(reopened.read(resumed.handle).artifacts).toHaveLength(1)
    expect(reopened.read(resumed.handle).candidates).toHaveLength(2)
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
})

describe('character cast budget follows the returned roster', () => {
  const castMember = (index: number) => ({ slotId: `slot-${index}`, name: `人物${index}`,
    role: index === 0 ? 'protagonist' : 'supporting', narrativeDuty: '查清盐引旧账', relations: [] })
  const castDetail = (index: number) => ({ slotId: `slot-${index}`, name: `人物${index}`, role: index === 0 ? 'protagonist' : 'supporting',
    gender: '未知', age: 30, ...Object.fromEntries(CHARACTER_DETAIL_DESCRIPTION_FIELDS.map(field => [field, '盐商旧账的知情人'])),
    currentState: { ...Object.fromEntries(CHARACTER_STATE_TEXT_FIELDS.map(field => [field, '扬州'])), updatedAtChapter: 1 } })
  function castRun(people: number, maxOutputTokens: number) {
    const outputs = [JSON.stringify({ slots: Array.from({ length: people }, (_, index) => castMember(index)) }),
      ...Array.from({ length: people }, (_, index) => JSON.stringify({ entries: [castDetail(index)] }))]
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: outputs[dispatch.mock.calls.length - 1] ?? '{"entries":[]}' }); return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    Object.assign(f.model, { maxTokens: maxOutputTokens,
      capabilities: { contextWindowTokens: 262144, maxOutputTokens: 65536, reasoning: false, structuredOutput: true, usage: true } })
    const run = f.owner.begin({ ...f.begin, operation: 'character-architecture', output: 'structured-data',
      promptKeys: ['character_dynamics'], skillStages: ['planning'] })
    const request = (purpose: string, nonce: string) => f.owner.execute({ handle: run.handle, invocationNonce: nonce,
      task: { ...task, purpose, output: 'structured-data' } })
    return Object.assign(f, { run, dispatch, request })
  }
  async function requestsUntilRefused(f: ReturnType<typeof castRun>, limit: number) {
    await f.request('character-architecture-manifest', 'manifest')
    for (let index = 0; index < limit; index++) {
      const refused = await f.request('character-architecture-details', `details-${index}`).then(() => false, (error: Error) => {
        if (!error.message.includes('ROOT_BUDGET_EXHAUSTED')) throw error
        return true
      })
      if (refused) break
    }
    return f.dispatch.mock.calls.length
  }

  it.each([65536, 4096])('lets a 40-person cast send 70 requests at max output %i, enough to cut every three-person batch down to single cards', async maxOutputTokens => {
    const f = castRun(40, maxOutputTokens)
    expect(await requestsUntilRefused(f, 120)).toBe(3 + (2 * 40 - Math.ceil(40 / 3)) + 1)
    expect(f.owner.read(f.run.handle).ledger!.policy).toMatchObject({ maxPhysicalRequests: 70, maxActiveElapsedMs: 70 * 112_500 })
  })

  it('sizes the roster request alone before the roster returns and keeps the frozen root budget across a reopen', async () => {
    const f = castRun(40, 65536)
    expect(f.owner.read(f.run.handle).ledger!.policy.maxPhysicalRequests).toBe(MAIN_GENERATION_POLICY.budget.maxPhysicalRequests)
    const frozen = f.db.prepare('SELECT budget_json FROM generation_roots WHERE root_action_id=?').pluck().get(f.run.handle.rootActionId)
    await requestsUntilRefused(f, 1)
    expect(f.db.prepare('SELECT budget_json FROM generation_roots WHERE root_action_id=?').pluck().get(f.run.handle.rootActionId)).toBe(frozen)
    const reopened = f.reopen(), resumed = await reopened.resume(f.run.handle)
    expect(resumed.ledger!.policy.maxPhysicalRequests).toBe(70)
    f.db.prepare(`UPDATE generation_runs SET binding_json=json_set(binding_json,'$."$characterRoster".budget.maxPhysicalRequests',500) WHERE run_id=?`).run(f.run.handle.runId)
    await expect(reopened.execute({ handle: resumed.handle, invocationNonce: 'tampered', task: { ...task, purpose: 'character-architecture-details', output: 'structured-data' } }))
      .rejects.toThrow('GENERATION_POLICY_BUDGET_MISMATCH')
  })

  it('stages a card for each of 70 people when every batch was split into single cards', async () => {
    const f = castRun(70, 65536)
    await f.request('character-architecture-manifest', 'manifest')
    for (let index = 0; index < 70; index++) await f.request('character-architecture-details', `details-${index}`)
    const artifacts = f.owner.read(f.run.handle).artifacts
    expect(artifacts).toHaveLength(71)
    const batch = f.owner.characterProposals.stage({ kind: 'generation', inputKind: 'architecture', handle: f.run.handle,
      manifestArtifactId: artifacts[0].artifactId, artifacts: artifacts.map(({ artifactId, revision, textHash }) => ({ artifactId, revision, textHash })) })
    expect(batch.items.map(item => item.fields.name)).toEqual(Array.from({ length: 70 }, (_, index) => `人物${index}`))
  })
})

describe('durable character proposals from actual generation artifacts', () => {
  async function architectureProposed() {
    const description = `${'众人声称他背叛了同伴，'.repeat(15)}但这些传闻并不属实，他从未背叛同伴。`
    const state = `${'旁人声称宝剑已经失窃，'.repeat(10)}消息并不属实，宝剑仍在木箱里。`
    const slots = ['林岚', '同伴', '证人'].map((name, index) => ({ slotId: `slot-${index}`, name,
      role: index === 0 ? 'protagonist' : 'supporting', narrativeDuty: '查清传闻', relations: [] }))
    const entries = slots.map(({ slotId, name, role }) => ({ slotId, name, role, gender: '未知', age: 18,
      ...Object.fromEntries(CHARACTER_DETAIL_DESCRIPTION_FIELDS.map(field => [field, `  ${description}  `])),
      currentState: { ...Object.fromEntries(CHARACTER_STATE_TEXT_FIELDS.map(field => [field, `  ${state}  `])), updatedAtChapter: 19 } }))
    const outputs = [JSON.stringify({ slots }), JSON.stringify({ entries })]
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: outputs[dispatch.mock.calls.length - 1] }); return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    const run = f.owner.begin({ ...f.begin, operation: 'character-architecture', output: 'structured-data',
      promptKeys: ['character_dynamics'], skillStages: ['planning'] })
    for (const purpose of ['character-architecture-manifest', 'character-architecture-details']) {
      await f.owner.execute({ handle: run.handle, invocationNonce: purpose, task: { ...task, purpose, output: 'structured-data' } })
    }
    const artifacts = f.owner.read(run.handle).artifacts
    const source = { kind: 'generation' as const, inputKind: 'architecture' as const, handle: run.handle,
      manifestArtifactId: artifacts[0].artifactId,
      artifacts: artifacts.map(({ artifactId, revision, textHash }) => ({ artifactId, revision, textHash })) }
    return { ...f, fixture: f, source, dispatch, description, state, artifacts }
  }
  it.each([1, 2] as const)('keeps architecture derivation v%s through stage, reopen, approval and replay', async version => {
    const f = await architectureProposed()
    let batch = f.owner.characterProposals.stage(f.source)
    const readEnvelope = () => f.fixture.db.prepare('SELECT raw_value,source_hash FROM character_identity_proposals WHERE proposal_id=?')
      .get(batch.proposalBatchId) as { raw_value: string; source_hash: string }
    if (version === 1) {
      const envelope = JSON.parse(readEnvelope().raw_value)
      envelope.proof = proveCharacterProposal(f.fixture.db, new GenerationRunRepository(() => f.fixture.db), 'project', f.source, false, () => {}, 1)
      envelope.batch.items = envelope.proof.items.map((item: { selectionKey: string }) => ({ ...item,
        resolution: batch.items.find(candidate => candidate.selectionKey === item.selectionKey)!.resolution }))
      delete envelope.architectureDerivationVersion
      const encoded = JSON.stringify(envelope)
      f.fixture.db.prepare('UPDATE character_identity_proposals SET raw_value=?,source_hash=? WHERE proposal_id=?')
        .run(encoded, textHash(encoded), batch.proposalBatchId)
      batch = envelope.batch
    }
    const expected = version === 1 ? Array.from(f.description).slice(0, 120).join('') : f.description
    for (const field of CHARACTER_DETAIL_DESCRIPTION_FIELDS) expect(batch.items[0].fields[field]).toBe(expected)
    const pendingEnvelope = readEnvelope()
    expect(JSON.parse(pendingEnvelope.raw_value).architectureDerivationVersion).toBe(version === 2 ? 2 : undefined)
    expect(f.owner.characterProposals.stage(f.source)).toEqual(batch)
    expect(readEnvelope()).toEqual(pendingEnvelope)
    const reopened = f.reopen()
    expect(reopened.characterProposals.read(batch.proposalBatchId)).toEqual(batch)
    expect(reopened.characterProposals.stage(f.source)).toEqual(batch)
    expect(readEnvelope()).toEqual(pendingEnvelope)
    expect(() => reopened.characterProposals.stage({ ...f.source, artifacts: f.source.artifacts.map((artifact, index) =>
      index === 0 ? { ...artifact, textHash: '0'.repeat(64) } : artifact) })).toThrow('CHARACTER_PROPOSAL_ARTIFACT_INVALID')
    const request = { proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: `adopt-architecture-v${version}`,
      selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })) }
    const approved = reopened.characterProposals.approve(request)
    const saved = f.fixture.db.prepare('SELECT appearance,personality,background,abilities,motivation,arc,notes FROM characters').all()
    expect(saved).toHaveLength(3)
    for (const row of saved) expect(row).toEqual(Object.fromEntries(CHARACTER_DETAIL_DESCRIPTION_FIELDS.map(field => [field, expected])))
    const approvedEnvelope = readEnvelope()
    expect(JSON.parse(approvedEnvelope.raw_value).architectureDerivationVersion).toBe(version === 2 ? 2 : undefined)
    const again = f.reopen()
    expect(again.characterProposals.read(batch.proposalBatchId)).toEqual(approved.batch)
    expect(again.characterProposals.approve(request)).toEqual(approved)
    expect(() => again.characterProposals.stage(f.source)).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
    expect(readEnvelope()).toEqual(approvedEnvelope)
    expect(again.read(f.source.handle).artifacts).toEqual(f.artifacts)
    f.fixture.db.exec("UPDATE project_core SET global_guidance='作者改动来源'")
    expect(() => again.characterProposals.stage(f.source)).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
    expect(readEnvelope()).toEqual(approvedEnvelope)
    expect(f.dispatch).toHaveBeenCalledTimes(2)
  })
  it.each(['unknown', 'misplaced'] as const)('rejects an %s architecture derivation marker', async mutation => {
    const f = mutation === 'unknown' ? await architectureProposed() : await proposed()
    const batch = f.owner.characterProposals.stage(f.source)
    const envelope = JSON.parse(f.db.prepare('SELECT raw_value FROM character_identity_proposals WHERE proposal_id=?').pluck().get(batch.proposalBatchId) as string)
    envelope.architectureDerivationVersion = mutation === 'unknown' ? 3 : 2
    const encoded = JSON.stringify(envelope)
    f.db.prepare('UPDATE character_identity_proposals SET raw_value=?,source_hash=? WHERE proposal_id=?').run(encoded, textHash(encoded), batch.proposalBatchId)
    expect(() => f.owner.characterProposals.read(batch.proposalBatchId)).toThrow('CHARACTER_PROPOSAL_RECEIPT_INVALID')
    expect(() => f.owner.characterProposals.stage(f.source)).toThrow('CHARACTER_PROPOSAL_RECEIPT_INVALID')
    expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(0)
  })
  async function proposed(beforeBegin?: (f: ReturnType<typeof fixture>) => void) {
    const output = JSON.stringify({ results: ['1:1', '2:1'].map(sourceId => ({ sourceId, characterCards: [{ name: '林岚', role: 'supporting', background: '模型背景', appearance: '模型外貌', notes: `来源${sourceId}` }] })) })
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: output }); return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    beforeBegin?.(f)
    const run = f.owner.begin({ ...f.begin, operation: 'planning-material-character-extraction', output: 'structured-data',
      promptKeys: ['planning_material_character_extraction'], authorInputs: [0, 1].map(index => ({ id: `planning-material:${index}`, text: JSON.stringify({ fileName: `资料${index}.txt`, text: '作者资料原文' }) })) })
    const execution = await f.owner.execute({ handle: run.handle, invocationNonce: 'extract', task: { ...task, purpose: 'planning-material-character-extraction', output: 'structured-data' } })
    const artifact = execution.run.artifacts[0]!
    const source = { kind: 'generation' as const, inputKind: 'planning-material' as const, handle: run.handle,
      artifacts: [{ artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash }] }
    return { ...f, fixture: f, source, dispatch }
  }
  it('stages equal names separately and writes IDs only after an explicit decision', async () => {
    const f = await proposed(), batch = f.owner.characterProposals.stage(f.source)
    expect(batch.items).toHaveLength(2)
    expect(new Set(batch.items.map(item => item.selectionKey)).size).toBe(2)
    expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(0)
    const request = { proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'adopt-cards',
      selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })) }
    const approved = f.owner.characterProposals.approve(request)
    expect(approved.created).toHaveLength(2)
    expect(new Set(approved.created.map(item => item.characterId)).size).toBe(2)
    expect(f.owner.characterProposals.approve(request)).toEqual(approved)
    expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(2)
    expect(f.owner.characterProposals.identitySnapshot().characters.every(item => item.provenance.kind === 'generated')).toBe(true)
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('edits a planning-material candidate at approval with author provenance and exact replay', async () => {
    const f = await proposed(), batch = f.owner.characterProposals.stage(f.source)
    const originalItems = structuredClone(batch.items)
    const request = { proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'edited-cards',
      selections: batch.items.map((item, index) => ({ selectionKey: item.selectionKey, action: index === 0 ? 'create' as const : 'keep-unresolved' as const })),
      edits: [{ selectionKey: batch.items[0]!.selectionKey, fields: { name: '作者改名', background: '作者补充背景' } }] }
    const approved = f.owner.characterProposals.approve(request)
    expect(approved.created).toHaveLength(1)
    const saved = f.db.prepare('SELECT name,background,notes,static_provenance AS provenance FROM characters').get() as {
      name: string; background: string; notes: string; provenance: string
    }
    expect(saved).toMatchObject({ name: '作者改名', background: '作者补充背景', notes: '来源1:1' })
    const provenance = JSON.parse(saved.provenance)
    expect(provenance.kind).toBe('generated')
    expect(provenance.fields.name.kind).toBe('author')
    expect(provenance.fields.background.kind).toBe('author')
    expect(provenance.fields.notes).toBeUndefined()
    expect(f.owner.characterProposals.read(batch.proposalBatchId).items).toEqual(originalItems)
    expect(f.owner.characterProposals.approve(request)).toEqual(approved)
    expect(() => f.owner.characterProposals.approve({ ...request, edits: [{ selectionKey: batch.items[0]!.selectionKey,
      fields: { name: '同 nonce 的不同改名' } }] })).toThrow('CHARACTER_APPROVAL_NONCE_CONFLICT')
    expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(1)
  })
  it('maps a partially edited candidate without overwriting existing author facts', async () => {
    let existingId = ''
    const f = await proposed(seed => seed.db.transaction(() => {
      const seeded = commitCharacterIdentities(seed.db, { approval: { operationId: 'seed-author', expectedRevision: 0,
        action: 'author-edit', source: { kind: 'author', source: { projectId: 'project', epoch: 'epoch-1', sourceId: 'author-roster',
          revision: 0, contentHash: textHash('作者原始角色') } } },
        changes: [], creations: [{ selectionKey: 'seed', fields: { name: '林岚', role: 'supporting', background: '作者背景', notes: '作者笔记' } }],
        retireIds: [], relationships: [], resolutions: [] }, () => true)
      refreshCharacterIdentityProjection(seed.db)
      existingId = seeded.created[0]!.characterId
    }).immediate())
    const batch = f.owner.characterProposals.stage(f.source)
    const request = { proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'map-edited',
      selections: batch.items.map((item, index) => index === 0
        ? { selectionKey: item.selectionKey, action: 'map' as const, characterId: existingId }
        : { selectionKey: item.selectionKey, action: 'keep-unresolved' as const }),
      edits: [{ selectionKey: batch.items[0]!.selectionKey, fields: { age: '32' } }] }
    const approved = f.owner.characterProposals.approve(request)
    const row = f.db.prepare('SELECT name,age,background,appearance,notes,static_provenance AS provenance FROM characters WHERE character_id=?')
      .get(existingId) as Record<string, string>
    expect(row).toMatchObject({ name: '林岚', age: '32', background: '作者背景', appearance: '模型外貌', notes: '作者笔记' })
    const provenance = JSON.parse(row.provenance)
    expect(provenance.kind).toBe('author')
    expect(provenance.fields.age.kind).toBe('author')
    expect(provenance.fields.appearance.kind).toBe('generated')
    expect(provenance.fields.background).toBeUndefined()
    expect(provenance.fields.notes).toBeUndefined()
    expect(f.owner.characterProposals.approve(request)).toEqual(approved)
  })
  it('rejects edited proposals after cancellation, source drift, or invalid target without touching characters', async () => {
    const f = await proposed(), batch = f.owner.characterProposals.stage(f.source)
    const base = { proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision, operationId: 'rejected-edit',
      selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' as const })),
      edits: [{ selectionKey: batch.items[0]!.selectionKey, fields: { name: '作者改名' } }] }
    expect(() => f.owner.characterProposals.approve({ ...base, edits: [{ selectionKey: 'foreign', fields: { name: '伪造' } }] }))
      .toThrow('CHARACTER_PROPOSAL_EDIT_INVALID')
    expect(() => f.owner.characterProposals.approve({ ...base, edits: [base.edits[0]!, base.edits[0]!] }))
      .toThrow('CHARACTER_PROPOSAL_EDIT_INVALID')
    expect(() => f.owner.characterProposals.approve({ ...base, selections: base.selections.map((item, index) => ({
      ...item, action: index === 0 ? 'keep-unresolved' as const : 'create' as const,
    })) })).toThrow('CHARACTER_PROPOSAL_EDIT_INVALID')
    expect(() => f.owner.characterProposals.approve({ ...base, expectedRevision: batch.revision + 1 }))
      .toThrow('CHARACTER_ID_REVISION_CONFLICT')
    expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(0)
    f.db.exec("UPDATE project_core SET global_guidance='作者的新约束'")
    expect(() => f.owner.characterProposals.approve(base)).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
    expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(0)
    f.owner.characterProposals.cancel({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision })
    expect(() => f.owner.characterProposals.approve(base)).toThrow('CHARACTER_PROPOSAL_CANCELLED')
    expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(0)
  })
  it('reopens pending proposals without generating again and adopts the exact historical source', async () => {
    const f = await proposed(), batch = f.owner.characterProposals.stage(f.source), reopened = f.reopen()
    expect(reopened.characterProposals.read(batch.proposalBatchId)).toEqual(batch)
    expect(reopened.characterProposals.approve({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision,
      operationId: 'adopt-reopened', selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' })) }).created).toHaveLength(2)
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('preserves cancelled proposals and refuses adoption after source drift or artifact tampering', async () => {
    const f = await proposed(), batch = f.owner.characterProposals.stage(f.source)
    expect(() => f.owner.characterProposals.stage({ ...f.source, artifacts: [{ ...f.source.artifacts[0]!, textHash: '0'.repeat(64) }] })).toThrow('CHARACTER_PROPOSAL_ARTIFACT_INVALID')
    f.db.exec("UPDATE project_core SET global_guidance='作者的新约束'")
    expect(() => f.owner.characterProposals.approve({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision,
      operationId: 'stale', selections: batch.items.map(item => ({ selectionKey: item.selectionKey, action: 'create' })) })).toThrow('CHARACTER_PROPOSAL_SOURCE_CHANGED')
    expect(f.owner.characterProposals.cancel({ proposalBatchId: batch.proposalBatchId, expectedRevision: batch.revision }).status).toBe('cancelled')
    expect(f.owner.characterProposals.read(batch.proposalBatchId).items).toHaveLength(2)
    expect(f.db.prepare('SELECT COUNT(*) FROM characters').pluck().get()).toBe(0)
  })
})

describe('main draft persistence and batch lineage', () => {
  const authorInputs = [{ id: 'draft:target-units', text: '20' }]
  const draftText = '清晨的街道渐渐苏醒，林岚带着昨日的线索走向城门。'
  function drafting(text = draftText) {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: `${text}\n点我继续生成后续内容` })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    return { ...f, fixture: f, dispatch }
  }
  async function generate(f: ReturnType<typeof drafting>, selection: BeginGenerationRequest,
    algorithm: DraftVisibleTextVersion = DRAFT_VISIBLE_TEXT_VERSION) {
    const run = f.owner.begin(selection)
    const execution = await f.owner.execute({ handle: run.handle, invocationNonce: `draft:${selection.chapterNumber}`, task })
    const raw = execution.run.artifacts[0]!
    const visible = sanitizeDraftText(raw.text, algorithm)
    f.owner.composeVisible(run.handle, [raw.artifactId], textHash(visible), algorithm)
    return { run, raw, request: { handle: run.handle, chapterNumber: selection.chapterNumber!, source: 'write' as const,
      expectedCompositionHash: textHash(visible), ...(selection.batchId ? { batchId: selection.batchId } : {}) } }
  }
  it('preserves the raw artifact and reopens one saved draft after a lost acknowledgement', async () => {
    const f = drafting(), generated = await generate(f, { ...f.begin, authorInputs })
    const saved = f.owner.commitDraft(generated.request)
    expect(saved.content).toBe(draftText)
    expect(f.owner.read(generated.run.handle).artifacts[0]!.text).toContain('点我继续生成后续内容')
    const reopened = f.reopen()
    expect(reopened.commitDraft(generated.request)).toEqual(saved)
    expect(reopened.readContext(generated.run.handle)).toMatchObject({ draftSave: { kind: 'current', receipt: saved }, attemptedPurposes: ['chapter-draft'] })
    expect(f.fixture.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('reads saved generation history after a legitimate revision merge and reopen without changing either draft', async () => {
    const f = drafting(), generated = await generate(f, { ...f.begin, authorInputs })
    const saved = f.owner.commitDraft(generated.request)
    const receipts = f.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=?').all(generated.run.handle.runId)
    const artifacts = f.owner.read(generated.run.handle).artifacts
    const mergedContent = '清晨的街道渐渐苏醒，林岚停在城门前，确认昨日的线索仍藏在信封里。'
    const revision = RevisionRepository.replacePending({ baseDraftId: saved.id, revisionType: 'refine', content: mergedContent,
      wordCount: mergedContent.length, expectedSource: { id: saved.id, chapterNumber: 1, version: saved.version,
        status: 'draft', content: saved.content } })
    RevisionRepository.mergeIntoDraft({ revisionId: revision.id, targetDraftId: saved.id,
      expectedDraftContent: saved.content, mergedContent, wordCount: mergedContent.length })
    expect(RevisionRepository.getFull(revision.id)).toMatchObject({ status: 'merged', mergedToDraftId: saved.id })

    const reopened = f.reopen()
    expect.soft(() => reopened.readContext(generated.run.handle)).not.toThrow()
    expect(reopened.readContext(generated.run.handle).draftSave).toEqual({ kind: 'changed' })
    expect(() => reopened.commitDraft(generated.request)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(f.fixture.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=?').all(generated.run.handle.runId))
      .toEqual(receipts)
    expect(reopened.read(generated.run.handle).artifacts).toEqual(artifacts)
    expect(f.fixture.db.prepare('SELECT body FROM contents JOIN drafts ON drafts.content_id=contents.id WHERE drafts.id=?')
      .pluck().get(saved.id)).toBe(mergedContent)
    expect(f.fixture.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('preserves a repeated refrain through composition, draft persistence and reopening', async () => {
    const refrain = '他又读了一遍石碑上的旧誓言，声音一字不差，像是在回答二十年前的自己：无论谁来到门前，我们都将为他留下一盏灯。'
    const manuscript = `第一次仪式开始了。\n\n${refrain}\n\n二十年后，他带着女儿再次站在石碑前。\n\n${refrain}`
    const f = drafting(manuscript), generated = await generate(f, { ...f.begin,
      authorInputs: [{ id: 'draft:target-units', text: '120' }] })
    expect(f.owner.readVisibleComposition(generated.run.handle)?.text).toBe(manuscript)
    const saved = f.owner.commitDraft(generated.request)
    expect(saved.content).toBe(manuscript)
    const reopened = f.reopen()
    expect(reopened.readVisibleComposition(generated.run.handle)?.text).toBe(manuscript)
    expect(reopened.readContext(generated.run.handle).draftSave).toEqual({ kind: 'current', receipt: saved })
    expect(reopened.commitDraft(generated.request)).toEqual(saved)
    expect(reopened.read(generated.run.handle).artifacts[0]).toEqual(generated.raw)
    expect(generated.raw.text).toBe(`${manuscript}\n点我继续生成后续内容`)
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('reads author-edited saved history but refuses to advance its batch', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    const edited = '作者修改后的当前正文。'
    DraftRepository.updateContent(saved.id, edited, edited.length)
    const reopened = f.reopen()
    expect(reopened.readContext(generated.run.handle).draftSave).toEqual({ kind: 'changed' })
    expect(reopened.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: false,
      nextChapterNumber: 2, completedChapters: [expect.objectContaining({ draftId: saved.id, contentHash: saved.contentHash })] })])
    expect(() => reopened.readBatch(batch.batchId)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(() => reopened.commitDraft(generated.request)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(() => reopened.begin({ ...f.begin, chapterNumber: 2, uiActionNonce: 'chapter2', authorInputs,
      batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId, selectedDraftIds: [saved.id] }))
      .toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(DraftRepository.getFull(saved.id)?.content).toBe(edited)
    expect(f.fixture.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it.each(['revision merge', 'author edit', 'deletion'])('lists completed batch history and an independent candidate after a legitimate %s', async change => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    const receipts = f.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=?').all(generated.run.handle.runId)
    const edited = '清晨的街道渐渐苏醒，林岚停在城门前，确认昨日的线索仍藏在信封里。'
    if (change === 'revision merge') {
      const revision = RevisionRepository.replacePending({ baseDraftId: saved.id, revisionType: 'refine', content: edited,
        wordCount: edited.length, expectedSource: { id: saved.id, chapterNumber: 1, version: saved.version,
          status: 'draft', content: saved.content } })
      RevisionRepository.mergeIntoDraft({ revisionId: revision.id, targetDraftId: saved.id,
        expectedDraftContent: saved.content, mergedContent: edited, wordCount: edited.length })
      expect(RevisionRepository.getFull(revision.id)).toMatchObject({ status: 'merged', mergedToDraftId: saved.id })
    } else if (change === 'deletion') {
      DraftRepository.delete(saved.id)
    } else {
      DraftRepository.updateContent(saved.id, edited, edited.length)
    }
    const independent = await generate(f, { ...f.begin, authorInputs, uiActionNonce: 'independent' })
    const reopened = f.reopen()
    expect(reopened.list(['chapter-draft', 'batch-chapters']).map(run => run.handle.runId)).toEqual(expect.arrayContaining([
      batch.rootHandle.runId, generated.run.handle.runId, independent.run.handle.runId,
    ]))
    expect(reopened.readContext(independent.run.handle).draftSave).toEqual({ kind: 'absent' })
    expect(reopened.readContext(generated.run.handle).draftSave).toEqual({ kind: 'changed' })
    expect(() => reopened.commitDraft(generated.request)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(f.fixture.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE run_id=?').all(generated.run.handle.runId)).toEqual(receipts)
    expect(DraftRepository.getFull(saved.id)?.content).toBe(change === 'deletion' ? undefined : edited)
    expect(f.fixture.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(change === 'deletion' ? 0 : 1)
    expect(f.dispatch).toHaveBeenCalledTimes(2)
    expect(reopened.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: false, nextChapterNumber: null })])
  })
  it('lists replaced batch drafts by their original receipt but refuses to advance', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    expect(f.owner.listBatches()[0]?.sourceCurrent).toBe(true)
    const replacement = DraftRepository.create({ chapterNumber: 1, source: 'write', content: '作者创建的新版本。', wordCount: 9 })
    const reopened = f.reopen()
    expect(reopened.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: false,
      nextChapterNumber: 2, completedChapters: [expect.objectContaining({ draftId: saved.id, version: saved.version, contentHash: saved.contentHash })] })])
    expect(() => reopened.readBatch(batch.batchId)).toThrow('GENERATION_BATCH_DRAFT_REPLACED')
    expect(() => reopened.begin({ ...f.begin, chapterNumber: 2, uiActionNonce: 'chapter2', authorInputs,
      batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId, selectedDraftIds: [saved.id] }))
      .toThrow('GENERATION_BATCH_DRAFT_REPLACED')
    expect(DraftRepository.getFull(saved.id)?.content).toBe(saved.content)
    expect(DraftRepository.getFull(replacement)?.content).toBe('作者创建的新版本。')
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('refuses to reopen a chapter written by an unfinished auto-finalize batch and keeps the batch resumable', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'auto_finalize', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    FinalizationRepository.commit({ finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: saved.content, contentHash: textHash(saved.content), contentRevision: 1, targetFileName: '第一章.txt' })

    expect(() => reopenFinalizedChapter('project', { chapterNumber: 1 })).toThrow('CHAPTER_REOPEN_BATCH_UNFINISHED')
    expect(f.owner.readBatch(batch.batchId)).toMatchObject({ nextChapterNumber: 1, completedChapters: [expect.objectContaining({ pendingFinalizationId: 'batch-final' })] })
    expect(f.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
  })
  it('reopens a chapter from an unfinished batch that can no longer resume because the author edited and finalized it', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request), edited = '作者修改后定稿的正文。'
    DraftRepository.updateContent(saved.id, edited, edited.length)
    FinalizationRepository.commit({ finalizationId: 'edited-final', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: edited, contentHash: textHash(edited), contentRevision: 1, targetFileName: '第一章.txt' })
    expect(() => f.owner.readBatch(batch.batchId)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')

    expect(reopenFinalizedChapter('project', { chapterNumber: 1 })).toMatchObject({ success: true, created: true })
  })
  it('refuses to reopen when reading an unfinished batch fails unexpectedly, instead of skipping the batch', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    FinalizationRepository.commit({ finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: saved.content, contentHash: textHash(saved.content), contentRevision: 1, targetFileName: '第一章.txt' })
    const broken = vi.spyOn(GenerationDraftEffects.prototype, 'readBatchHistory').mockImplementation(() => { throw new TypeError('unexpected') })
    cleanups.push(() => broken.mockRestore())

    expect(() => reopenFinalizedChapter('project', { chapterNumber: 1 })).toThrow('unexpected')
    expect(f.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
  })
  it('reopens a chapter written by a finished batch', async () => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    FinalizationRepository.commit({ finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: saved.content, contentHash: textHash(saved.content), contentRevision: 1, targetFileName: '第一章.txt' })

    expect(reopenFinalizedChapter('project', { chapterNumber: 1 })).toMatchObject({ success: true, created: true })
  })
  it('reopens a finalized chapter after its automatic batch is cancelled mid-chapter, but not while the next chapter is still generating (#568)', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章'),(3,'第三章')")
    const batch = f.owner.beginBatch({ mode: 'auto_finalize', range: { startChapter: 1, endChapter: 3 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const selection = { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId }
    const first = await generate(f, selection), saved = f.owner.commitDraft(first.request)
    FinalizationRepository.commit({ finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1, chapterTitle: '第一章', content: saved.content,
      contentHash: saved.contentHash, contentRevision: 1, targetFileName: '第一章.txt' })
    FinalizationRepository.markPublished('batch-final')
    const post = PostProcessRepository.createRun({ triggerSourceType: 'chapter_finalize', triggerSourceId: '1', sourceLabel: '第一章',
      finalizedSource: { finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1, contentHash: saved.contentHash },
      steps: [{ key: 'kb_import', label: '知识库', critical: true }, { key: 'chapter_notes', label: '章节笔记', critical: true }] })
    PostProcessRepository.markStepOk(post, 'kb_import')
    PostProcessRepository.markStepOk(post, 'chapter_notes')
    expect(f.owner.confirmBatchFinalization({ batchId: batch.batchId, chapterNumber: 1, finalizationId: 'batch-final' }).nextChapterNumber).toBe(2)

    let started!: () => void
    const dispatched = new Promise<void>(resolve => { started = resolve })
    f.dispatch.mockImplementationOnce((_request, options) => new Promise((_resolve, reject) => {
      started()
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
    }))
    const second = f.owner.begin({ ...selection, chapterNumber: 2, uiActionNonce: 'chapter2', selectedFinalizedDraftIds: [saved.id] })
    const execution = f.owner.execute({ handle: second.handle, invocationNonce: 'draft:2', task }).catch(error => error)
    await dispatched
    expect(() => reopenFinalizedChapter('project', { chapterNumber: 1 })).toThrow('CHAPTER_REOPEN_BATCH_UNFINISHED')

    f.owner.cancel(second.handle)
    await execution
    expect(reopenFinalizedChapter('project', { chapterNumber: 1 })).toMatchObject({ success: true, created: true })
    expect(DraftRepository.getMeta(saved.id)?.status).toBe('finalized')
  })
  it('refuses to reopen a chapter written by a paused auto-finalize batch', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'auto_finalize', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    FinalizationRepository.commit({ finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: saved.content, contentHash: saved.contentHash, contentRevision: 1, targetFileName: '第一章.txt' })
    f.owner.pause(generated.run.handle)

    expect(() => reopenFinalizedChapter('project', { chapterNumber: 1 })).toThrow('CHAPTER_REOPEN_BATCH_UNFINISHED')
    expect(f.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
  })
  it('reopens a chapter written by a batch whose root was blocked and can never continue (#568)', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'auto_finalize', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const selection = { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId }
    const first = await generate(f, selection), saved = f.owner.commitDraft(first.request)
    FinalizationRepository.commit({ finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1, chapterTitle: '第一章', content: saved.content,
      contentHash: saved.contentHash, contentRevision: 1, targetFileName: '第一章.txt' })
    FinalizationRepository.markPublished('batch-final')
    const post = PostProcessRepository.createRun({ triggerSourceType: 'chapter_finalize', triggerSourceId: '1', sourceLabel: '第一章',
      finalizedSource: { finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1, contentHash: saved.contentHash },
      steps: [{ key: 'kb_import', label: '知识库', critical: true }, { key: 'chapter_notes', label: '章节笔记', critical: true }] })
    PostProcessRepository.markStepOk(post, 'kb_import')
    PostProcessRepository.markStepOk(post, 'chapter_notes')
    expect(f.owner.confirmBatchFinalization({ batchId: batch.batchId, chapterNumber: 1, finalizationId: 'batch-final' }).nextChapterNumber).toBe(2)
    expect(() => reopenFinalizedChapter('project', { chapterNumber: 1 })).toThrow('CHAPTER_REOPEN_BATCH_UNFINISHED')

    new GenerationRunRepository(() => f.db).block(batch.rootHandle.rootActionId, 'ROOT_BUDGET_EXHAUSTED')
    expect(() => f.owner.begin({ ...selection, chapterNumber: 2, uiActionNonce: 'chapter2', selectedFinalizedDraftIds: [saved.id] }))
      .toThrow('GENERATION_DIRECTORY_CONTINUATION_BLOCKED')

    expect(reopenFinalizedChapter('project', { chapterNumber: 1 })).toMatchObject({ success: true, created: true })
    expect(DraftRepository.getMeta(saved.id)?.status).toBe('finalized')
  })
  function trash(f: ReturnType<typeof drafting>) {
    vi.mocked(getCurrentProjectPath).mockReturnValue(f.root)
    cleanups.push(() => vi.mocked(getCurrentProjectPath).mockReturnValue(null))
    return new ChapterDeletionService({ createOperationId: () => 'trash-1',
      cleaner: { async removeManuscript() {}, async removeKnowledgeDocument() {} },
      finalizations: { retry: async request => ({ success: true, committed: true, finalizationId: request.finalizationId, publicationStatus: 'published' }) } })
  }
  async function autoFinalizedFirstChapter(f: ReturnType<typeof drafting>, endChapter: number, postProcessed = true) {
    const batch = f.owner.beginBatch({ mode: 'auto_finalize', range: { startChapter: 1, endChapter }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const saved = f.owner.commitDraft((await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })).request)
    FinalizationRepository.commit({ finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1, chapterTitle: '第一章', content: saved.content,
      contentHash: saved.contentHash, contentRevision: 1, targetFileName: '第一章.txt' })
    FinalizationRepository.markPublished('batch-final')
    FinalizationRepository.linkKnowledgeDocument(saved.id, 'kb-batch-1')
    const post = PostProcessRepository.createRun({ triggerSourceType: 'chapter_finalize', triggerSourceId: '1', sourceLabel: '第一章',
      finalizedSource: { finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1, contentHash: saved.contentHash },
      steps: [{ key: 'kb_import', label: '知识库', critical: true }, { key: 'chapter_notes', label: '章节笔记', critical: true }] })
    PostProcessRepository.markStepOk(post, 'kb_import')
    if (!postProcessed) return { batch, saved }
    PostProcessRepository.markStepOk(post, 'chapter_notes')
    f.owner.confirmBatchFinalization({ batchId: batch.batchId, chapterNumber: 1, finalizationId: 'batch-final' })
    return { batch, saved }
  }
  const everyRow = (db: InstanceType<typeof Database>) => Object.fromEntries((db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").pluck().all() as string[])
    .map(table => [table, db.prepare(`SELECT * FROM "${table}"`).all()]))
  it('refuses to restore a trashed chapter of an unfinished auto-finalize batch, leaving every row and the batch as they were', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const { batch, saved } = await autoFinalizedFirstChapter(f, 2)
    expect(f.owner.readBatch(batch.batchId).nextChapterNumber).toBe(2)
    const s = trash(f)
    expect(await s.delete(f.root, { draftId: saved.id, chapterNumber: 1 })).toMatchObject({ success: true, committed: true })
    expect(() => f.owner.readBatch(batch.batchId)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    const before = everyRow(f.db)

    await expect(s.restore(f.root, 'project', { deletionId: 'trash-1', draftId: saved.id, expectedMode: 'into-gap' }))
      .rejects.toThrow(/^CHAPTER_RESTORE_BATCH_UNFINISHED$/u)
    expect(everyRow(f.db)).toEqual(before)
    expect(() => f.owner.readBatch(batch.batchId)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
  })
  it('refuses to restore the last chapter of an auto-finalize batch when its post-processing had not finished before deletion', async () => {
    const f = drafting()
    const { batch, saved } = await autoFinalizedFirstChapter(f, 1, false)
    expect(f.owner.readBatch(batch.batchId).nextChapterNumber).toBe(1)
    const s = trash(f)
    expect(await s.delete(f.root, { draftId: saved.id, chapterNumber: 1 })).toMatchObject({ success: true, committed: true })
    const before = everyRow(f.db)

    await expect(s.restore(f.root, 'project', { deletionId: 'trash-1', draftId: saved.id, expectedMode: 'into-gap' }))
      .rejects.toThrow(/^CHAPTER_RESTORE_BATCH_UNFINISHED$/u)
    expect(everyRow(f.db)).toEqual(before)
  })
  it('restores a trashed chapter once its auto-finalize batch has finished', async () => {
    const f = drafting()
    const { batch, saved } = await autoFinalizedFirstChapter(f, 1)
    expect(f.owner.readBatch(batch.batchId).nextChapterNumber).toBeNull()
    const s = trash(f)
    await s.delete(f.root, { draftId: saved.id, chapterNumber: 1 })

    expect(await s.restore(f.root, 'project', { deletionId: 'trash-1', draftId: saved.id, expectedMode: 'into-gap' }))
      .toMatchObject({ success: true, outcome: 'restored', chapterNumber: 1, draftId: saved.id })
    expect(DraftRepository.getMeta(saved.id)?.status).toBe('finalized')
  })
  it('restores a trashed chapter that an unfinished batch never wrote', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章'),(3,'第三章')")
    const { batch } = await autoFinalizedFirstChapter(f, 2)
    const content = '作者自己写的第三章。'
    const own = DraftRepository.create({ chapterNumber: 3, source: 'write', content, wordCount: content.length })
    FinalizationRepository.commit({ finalizationId: 'own-final', draftId: own, chapterNumber: 3, chapterTitle: '第三章', content,
      contentHash: textHash(content), contentRevision: 1, targetFileName: '第三章.txt' })
    FinalizationRepository.linkKnowledgeDocument(own, 'kb-own-3')
    const s = trash(f)
    await s.delete(f.root, { draftId: own, chapterNumber: 3 })

    expect(await s.restore(f.root, 'project', { deletionId: 'trash-1', draftId: own, expectedMode: 'into-gap' }))
      .toMatchObject({ success: true, outcome: 'restored', chapterNumber: 3, draftId: own })
    expect(f.owner.readBatch(batch.batchId).nextChapterNumber).toBe(2)
  })
  it.each(['published', 'pending'] as const)('ends a review batch once the author finalizes a chapter it wrote, so that chapter reopens (%s, #568)', async state => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const selection = { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId }
    const saved = f.owner.commitDraft((await generate(f, selection)).request)
    expect(f.owner.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: true, nextChapterNumber: 2 })])
    FinalizationRepository.commit({ finalizationId: 'author-final', draftId: saved.id, chapterNumber: 1, chapterTitle: '第一章', content: saved.content,
      contentHash: saved.contentHash, contentRevision: 1, targetFileName: '第一章.txt' })
    if (state === 'published') FinalizationRepository.markPublished('author-final')

    expect(f.owner.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: false, nextChapterNumber: 2 })])
    expect(() => f.owner.begin({ ...selection, chapterNumber: 2, uiActionNonce: 'chapter2', selectedDraftIds: [saved.id] }))
      .toThrow('GENERATION_BATCH_FINALIZATION_CONFLICT')
    expect(reopenFinalizedChapter('project', { chapterNumber: 1 })).toMatchObject({ success: true, created: true })
  })
  it('ends a review batch whose next chapter had already started when the author finalized the chapter before it (#568)', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const selection = { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId }
    const saved = f.owner.commitDraft((await generate(f, selection)).request)
    const interrupted = f.owner.begin({ ...selection, chapterNumber: 2, uiActionNonce: 'chapter2', selectedDraftIds: [saved.id] })
    FinalizationRepository.commit({ finalizationId: 'author-final', draftId: saved.id, chapterNumber: 1, chapterTitle: '第一章', content: saved.content,
      contentHash: saved.contentHash, contentRevision: 1, targetFileName: '第一章.txt' })
    FinalizationRepository.markPublished('author-final')

    expect(f.owner.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: false, nextChapterNumber: 2,
      currentChapterRunHandle: interrupted.handle })])
    expect(() => f.owner.readBatch(batch.batchId)).toThrow('GENERATION_BATCH_FINALIZATION_CONFLICT')
    expect(reopenFinalizedChapter('project', { chapterNumber: 1 })).toMatchObject({ success: true, created: true })
  })
  it('ends a review batch once the author finalizes an older draft of a chapter it wrote, so that chapter reopens (#568)', async () => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const older = '作者先前手写的第一章。'
    const olderId = DraftRepository.create({ chapterNumber: 1, source: 'write', content: older, wordCount: older.length })
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const selection = { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId }
    const saved = f.owner.commitDraft((await generate(f, selection)).request)
    expect(saved.version).toBe(2)
    FinalizationRepository.commit({ finalizationId: 'older-final', draftId: olderId, chapterNumber: 1, chapterTitle: '第一章', content: older,
      contentHash: textHash(older), contentRevision: 1, targetFileName: '第一章.txt' })

    expect(f.owner.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: false, nextChapterNumber: 2 })])
    expect(() => f.owner.begin({ ...selection, chapterNumber: 2, uiActionNonce: 'chapter2', selectedDraftIds: [saved.id] }))
      .toThrow('GENERATION_BATCH_FINALIZATION_CONFLICT')
    expect(reopenFinalizedChapter('project', { chapterNumber: 1 })).toMatchObject({ success: true, created: true })
  })
  it.each(['draft_review', 'auto_finalize'] as const)('reads revised finalization without crediting the original %s batch', async mode => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode, range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request), revised = '林岚确认信封中的线索后，走向城门。'
    FinalizationRepository.commit({ finalizationId: 'revised-finalization', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: revised, contentHash: textHash(revised), contentRevision: 1, targetFileName: '第一章.txt' })
    FinalizationRepository.markPublished('revised-finalization')
    const post = PostProcessRepository.createRun({ triggerSourceType: 'chapter_finalize', triggerSourceId: '1', sourceLabel: '第一章',
      finalizedSource: { finalizationId: 'revised-finalization', draftId: saved.id, chapterNumber: 1, contentHash: textHash(revised) },
      steps: [{ key: 'kb_import', label: '知识库', critical: true }, { key: 'chapter_notes', label: '章节笔记', critical: true }] })
    PostProcessRepository.markStepOk(post, 'kb_import')
    PostProcessRepository.markStepOk(post, 'chapter_notes')
    const reopened = f.reopen(), history = reopened.listBatches()[0]!
    expect(history).toMatchObject({ sourceCurrent: false, nextChapterNumber: mode === 'auto_finalize' ? 1 : null,
      completedChapters: [{ draftId: saved.id, contentHash: saved.contentHash, postProcessComplete: false }] })
    expect(history.currentChapterRunHandle).toBeUndefined()
    expect(history.completedChapters[0]?.finalizationId).toBeUndefined()
    expect(history.completedChapters[0]?.pendingFinalizationId).toBeUndefined()
    expect(() => reopened.confirmBatchFinalization({ batchId: batch.batchId, chapterNumber: 1, finalizationId: 'revised-finalization' }))
      .toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(() => reopened.commitDraft(generated.request)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(DraftRepository.getFull(saved.id)).toMatchObject({ status: 'finalized', content: revised })
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('refuses to advance a batch whose unedited final was replaced by a lower-version draft', async () => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    FinalizationRepository.commit({ finalizationId: 'batch-final', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: saved.content, contentHash: textHash(saved.content), contentRevision: 1, targetFileName: '第一章.txt' })
    const older = '作者更早写下的第一章。'
    f.db.prepare('INSERT INTO contents(id,body) VALUES(9001,?)').run(older)
    f.db.prepare("INSERT INTO drafts_all(id,chapter_number,version,status,source,content_id,word_count) VALUES(9001,1,0,'draft','write',9001,10)").run()
    registerAsReopenDraft(f.db, 9001)
    FinalizationRepository.commit({ finalizationId: 'older-final', draftId: 9001, chapterNumber: 1,
      chapterTitle: '第一章', content: older, contentHash: textHash(older), contentRevision: 1, targetFileName: '第一章 旧.txt' })

    const reopened = f.reopen()
    expect(DraftRepository.getMeta(saved.id)?.status).toBe('superseded')
    expect(reopened.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: false })])
    expect(() => reopened.readBatch(batch.batchId)).toThrow('GENERATION_BATCH_DRAFT_REPLACED')
  })
  it('still lists a batch whose revised finalization was later replaced by a newer final', async () => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request), revised = '林岚确认信封中的线索后，走向城门。'
    FinalizationRepository.commit({ finalizationId: 'revised-finalization', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: revised, contentHash: textHash(revised), contentRevision: 1, targetFileName: '第一章.txt' })
    const rewrite = '林岚在城门口停下，回头看了一眼灯塔。'
    const reopenedDraft = FinalizationRepository.reopen({ chapterNumber: 1 })
    if (!reopenedDraft.success) throw new Error('reopen failed')
    const replacement = reopenedDraft.draftId
    DraftRepository.updateContent(replacement, rewrite, 18)
    FinalizationRepository.commit({ finalizationId: 'replacing-finalization', draftId: replacement, chapterNumber: 1,
      chapterTitle: '第一章', content: rewrite, contentHash: textHash(rewrite), contentRevision: 1, targetFileName: '第一章 新.txt' })

    const reopened = f.reopen()
    expect(DraftRepository.getMeta(saved.id)?.status).toBe('superseded')
    expect(reopened.listBatches()).toEqual([expect.objectContaining({ batchId: batch.batchId, sourceCurrent: false,
      completedChapters: [expect.objectContaining({ draftId: saved.id, contentHash: saved.contentHash })] })])
  })
  it.each(['hash', 'unrelated snapshot', 'chapter', 'unfinalized draft'])('rejects a corrupt %s outbox despite changed batch prose', async corruption => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode: 'auto_finalize', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request), revised = '修订后的定稿正文。'
    FinalizationRepository.commit({ finalizationId: 'revised-finalization', draftId: saved.id, chapterNumber: 1,
      chapterTitle: '第一章', content: revised, contentHash: textHash(revised), contentRevision: 1, targetFileName: '第一章.txt' })
    if (corruption === 'hash') f.db.exec("UPDATE finalization_outbox_all SET content_hash='invalid'")
    if (corruption === 'unrelated snapshot') f.db.prepare('UPDATE finalization_outbox_all SET content_snapshot=?,content_hash=?')
      .run('无关但哈希自洽的正文。', textHash('无关但哈希自洽的正文。'))
    if (corruption === 'chapter') f.db.exec('UPDATE finalization_outbox_all SET chapter_number=2')
    if (corruption === 'unfinalized draft') f.db.exec("UPDATE drafts_all SET status='draft'")
    const reopened = f.reopen()
    expect(() => reopened.listBatches()).toThrow('GENERATION_BATCH_FINALIZATION_CONFLICT')
    expect(() => reopened.readBatch(batch.batchId)).toThrow('GENERATION_BATCH_FINALIZATION_CONFLICT')
  })
  it.each(['edited', 'replaced'])('keeps validating later receipts after an earlier batch draft is %s', async change => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const selection = { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId }
    const first = await generate(f, selection), saved = f.owner.commitDraft(first.request)
    const second = await generate(f, { ...selection, chapterNumber: 2, uiActionNonce: 'chapter2', selectedDraftIds: [saved.id] })
    f.owner.commitDraft(second.request)
    if (change === 'edited') DraftRepository.updateContent(saved.id, '作者修改后的正文。', 9)
    else DraftRepository.create({ chapterNumber: 1, source: 'write', content: '作者的新版本。', wordCount: 7 })
    f.db.prepare("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.draftCommit.contentHash','invalid') WHERE run_id=?")
      .run(second.run.handle.runId)
    const reopened = f.reopen()
    expect(() => reopened.listBatches()).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(() => reopened.readBatch(batch.batchId)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(f.dispatch).toHaveBeenCalledTimes(2)
  })
  it('rejects corrupted batch receipts when listing history after reopen', async () => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    f.db.exec("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.draftCommit.contentHash','invalid') WHERE json_extract(usage_receipt_json,'$.draftCommit') IS NOT NULL")
    const reopened = f.reopen()
    expect(() => reopened.listBatches()).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(() => reopened.commitDraft(generated.request)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(DraftRepository.getFull(saved.id)?.content).toBe(draftText)
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it.each([
    'UPDATE drafts_all SET version=version+1',
    "UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.draftCommit.contentHash','invalid')",
  ])('still rejects invalid saved history after reopen: %s', async corruption => {
    const f = drafting(), generated = await generate(f, { ...f.begin, authorInputs })
    f.owner.commitDraft(generated.request)
    f.db.exec(corruption)
    const reopened = f.reopen()
    expect(() => reopened.readContext(generated.run.handle)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(() => reopened.commitDraft(generated.request)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it.each([false, true])('reads an original v1 composition without changing its hash or saved draft: saved=%s', async savedBeforeReopen => {
    const refrain = '他又读了一遍石碑上的旧誓言，声音一字不差，像是在回答二十年前的自己：无论谁来到门前，我们都将为他留下一盏灯。'
    const first = `第一次仪式开始了。\n\n${refrain}`
    const laterScene = '二十年后，他带着女儿再次站在石碑前。'
    const manuscript = `${first}\n\n${laterScene}\n\n${refrain}`
    const legacyVisible = `${first}\n\n${laterScene}`
    const f = drafting(manuscript), generated = await generate(f, { ...f.begin,
      authorInputs: [{ id: 'draft:target-units', text: '80' }] }, 'draft-visible-v1')
    const saved = savedBeforeReopen ? f.owner.commitDraft(generated.request) : undefined
    const row = f.db.prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts WHERE run_id=?')
      .get(generated.run.handle.runId) as { attempt_id: string; usage_receipt_json: string }
    const usage = JSON.parse(row.usage_receipt_json)
    expect(usage.visibleComposition).toMatchObject({ algorithm: 'draft-visible-v1', textHash: textHash(legacyVisible) })
    expect(() => f.owner.composeVisible(generated.run.handle, [generated.raw.artifactId], textHash(manuscript), DRAFT_VISIBLE_TEXT_VERSION))
      .toThrow('GENERATION_COMPOSITION_ALGORITHM_CHANGED')
    const reopened = f.reopen()
    expect(reopened.read(generated.run.handle).artifacts[0]).toEqual(generated.raw)
    expect(reopened.readVisibleComposition(generated.run.handle)?.text).toBe(legacyVisible)
    expect(reopened.readContext(generated.run.handle).composition?.text).toBe(legacyVisible)
    if (saved) {
      expect(saved.content).toBe(legacyVisible)
      expect(reopened.readContext(generated.run.handle).draftSave).toEqual({ kind: 'current', receipt: saved })
      expect(reopened.commitDraft(generated.request)).toEqual(saved)
      expect(f.fixture.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
    }
    expect(f.fixture.db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE attempt_id=?').pluck().get(row.attempt_id))
      .toBe(row.usage_receipt_json)
    usage.visibleComposition.textHash = textHash(manuscript)
    f.fixture.db.prepare('UPDATE generation_attempts SET usage_receipt_json=? WHERE attempt_id=?').run(JSON.stringify(usage), row.attempt_id)
    expect(() => reopened.readVisibleComposition(generated.run.handle)).toThrow('GENERATION_COMPOSITION_INTEGRITY_FAILED')
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('saves a complete oversized composition and replays the same receipt', async () => {
    const f = drafting(draftText.repeat(2)), generated = await generate(f, { ...f.begin, authorInputs })
    const saved = f.owner.commitDraft(generated.request)
    expect(saved.content).toBe(draftText.repeat(2))
    const reopened = f.reopen()
    expect(reopened.commitDraft(generated.request)).toEqual(saved)
    expect(reopened.readContext(generated.run.handle).draftSave).toEqual({ kind: 'current', receipt: saved })
    expect(f.fixture.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })

  it('refuses a selected LENGTH composition even when its count is in range', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: draftText })
      return { finishReason: 'length', usage: null }
    })
    const f = fixture(dispatch)
    const generated = await generate({ ...f, fixture: f, dispatch }, { ...f.begin, authorInputs })
    expect(() => f.owner.commitDraft(generated.request)).toThrow('GENERATION_DRAFT_INCOMPLETE')
    expect(f.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(0)
  })
  it('composes the single condense revision as a replacement of the oversized draft and commits it', async () => {
    const texts = [draftText.repeat(2), draftText]
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: texts.shift()! })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    const generated = await generate({ ...f, fixture: f, dispatch }, { ...f.begin, authorInputs })
    const condense = await f.owner.execute({ handle: generated.run.handle, invocationNonce: 'draft:condense',
      task: { ...task, purpose: 'chapter-draft-condense' } })
    const condensedId = condense.run.artifacts.at(-1)!.artifactId
    expect(() => f.owner.composeVisible(generated.run.handle, [condensedId], textHash(draftText), DRAFT_VISIBLE_TEXT_VERSION))
      .toThrow('GENERATION_COMPOSITION_SOURCE_INVALID')
    const composed = f.owner.composeVisible(generated.run.handle, [generated.raw.artifactId, condensedId], textHash(draftText), DRAFT_VISIBLE_TEXT_VERSION)
    expect(composed.text).toBe(draftText)
    const saved = f.owner.commitDraft({ ...generated.request, expectedCompositionHash: textHash(draftText) })
    expect(saved.content).toBe(draftText)
    expect(f.owner.readContext(generated.run.handle).attemptedPurposes).toEqual(['chapter-draft', 'chapter-draft-condense'])
    expect(f.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
  })
  it.each([1400, 1450])('saves the complete %i-unit condense revision without requiring a shorter replacement', async units => {
    const original = `${'原'.repeat(1400)}。`, replacement = `${'修'.repeat(units)}。`
    const texts = [original, replacement]
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: texts.shift()! })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    const generated = await generate({ ...f, fixture: f, dispatch }, { ...f.begin, authorInputs: [{ id: 'draft:target-units', text: '1000' }] })
    const condense = await f.owner.execute({ handle: generated.run.handle, invocationNonce: 'draft:condense',
      task: { ...task, purpose: 'chapter-draft-condense' } })
    const composed = f.owner.composeVisible(generated.run.handle, [generated.raw.artifactId, condense.run.artifacts.at(-1)!.artifactId],
      undefined, DRAFT_VISIBLE_TEXT_VERSION)
    expect(composed.text).toBe(replacement)
    const saved = f.owner.commitDraft({ ...generated.request, expectedCompositionHash: textHash(replacement) })
    expect(saved).toMatchObject({ content: replacement, contentHash: textHash(replacement) })
    expect(f.db.prepare('SELECT c.body,d.word_count FROM drafts d JOIN contents c ON c.id=d.content_id WHERE d.id=?').get(saved.id))
      .toEqual({ body: replacement, word_count: units })
    expect(f.owner.readContext(generated.run.handle).attemptedPurposes).toEqual(['chapter-draft', 'chapter-draft-condense'])
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('refuses a condense revision that replaces a draft already within the frozen target maximum', async () => {
    const shorter = '清晨的街道渐渐苏醒，林岚走向城门。'
    const texts = [draftText, shorter]
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: texts.shift()! })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    const generated = await generate({ ...f, fixture: f, dispatch }, { ...f.begin, authorInputs })
    const condense = await f.owner.execute({ handle: generated.run.handle, invocationNonce: 'draft:condense',
      task: { ...task, purpose: 'chapter-draft-condense' } })
    expect(() => f.owner.composeVisible(generated.run.handle, [generated.raw.artifactId, condense.run.artifacts.at(-1)!.artifactId],
      textHash(shorter), DRAFT_VISIBLE_TEXT_VERSION)).toThrow('GENERATION_COMPOSITION_NO_PROGRESS')
    expect(f.owner.readVisibleComposition(generated.run.handle)?.text).toBe(draftText)
  })
  it.each([
    [1399, 'GENERATION_DRAFT_INCOMPLETE'],
    [1400, null],
    [2600, null],
    [2601, null],
  ] as const)('enforces the exact main-owned 2000-unit boundary at %i', async (units, error) => {
    const text = '正'.repeat(units), f = drafting(text)
    const generated = await generate(f, { ...f.begin, authorInputs: [{ id: 'draft:target-units', text: '2000' }] })
    if (error) {
      expect(() => f.owner.commitDraft(generated.request)).toThrow(error)
      expect(f.fixture.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(0)
    } else {
      expect(f.owner.commitDraft(generated.request).content).toBe(text)
      expect(f.fixture.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
    }
    expect(f.dispatch).toHaveBeenCalledTimes(1)
  })
  it('refuses a formal save after a structured character fact changes', async () => {
    const f = drafting(), generated = await generate(f, { ...f.begin, authorInputs })
    f.db.exec("INSERT INTO characters(character_id,name) VALUES('author-character','新角色')")
    expect(() => f.owner.commitDraft(generated.request)).toThrow('GENERATION_SOURCE_CHANGED')
    expect(f.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(0)
    expect(f.owner.readVisibleComposition(generated.run.handle)?.text).toBe(draftText)
  })
  it.each(['项目指导', '剧情线', '角色关系'])('preserves the candidate and refuses a save after %s changes', async source => {
    const f = drafting()
    if (source === '角色关系') f.db.exec("INSERT INTO characters(character_id,name) VALUES('甲','林岚'),('乙','周平'); INSERT INTO character_identity_approvals VALUES('作者确认','合成摘要','{}')")
    const generated = await generate(f, { ...f.begin, authorInputs })
    if (source === '项目指导') {
      const directory = path.join(f.root, 'project', 'prompts')
      fs.mkdirSync(directory, { recursive: true })
      fs.writeFileSync(path.join(directory, '作者指导.md'), '作者新增的本项目要求')
    } else if (source === '剧情线') {
      f.db.exec("INSERT INTO narrative_thread_plans(title,type,target_start_chapter,target_end_chapter,author_intent) VALUES('城门之谜','主线',1,2,'逐步揭开真相')")
    } else {
      f.db.exec("INSERT INTO character_relationships VALUES('关系一','甲','乙','同伴','林岚','周平','{}','作者确认')")
    }
    expect(() => f.owner.commitDraft(generated.request)).toThrow('GENERATION_SOURCE_CHANGED')
    expect(f.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(0)
    expect(f.owner.readVisibleComposition(generated.run.handle)?.text).toBe(draftText)
  })
  it.each(['draft-visible-v1', DRAFT_VISIBLE_TEXT_VERSION] as const)('keeps %s chapter lineage, pending recovery identity and the original batch root', async algorithm => {
    const f = drafting()
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const selection = { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId }
    const first = await generate(f, selection, algorithm), saved = f.owner.commitDraft(first.request)
    expect(f.owner.readBatch(batch.batchId).nextChapterNumber).toBe(2)
    expect(() => f.owner.begin({ ...selection, chapterNumber: 2, uiActionNonce: 'chapter2' })).toThrow('GENERATION_BATCH_LINEAGE_INVALID')
    const materialDecision: NonNullable<BeginGenerationRequest['materialDecision']> = {
      version: 1, verdict: 'admitted', promptHash: 'b'.repeat(64),
      capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 24 },
      coverage: { required: 2, included: 2, complete: true },
      included: [
        { sourceId: 'author:required', revision: 1, contentHash: 'a'.repeat(64), category: 'author', required: true, units: 12 },
        { sourceId: `candidate:${saved.id}`, revision: saved.version, contentHash: saved.contentHash,
          category: 'finalized-history', required: true, units: 12 },
      ],
      omitted: [],
    }
    const next = f.owner.begin({ ...selection, chapterNumber: 2, uiActionNonce: 'chapter2', selectedDraftIds: [saved.id], materialDecision })
    expect(f.owner.readContext(next.handle).selectedDrafts).toMatchObject([{ draftId: saved.id, required: true }])
    expect(f.owner.readBatch(batch.batchId).currentChapterRunHandle).toEqual(next.handle)
    expect(() => f.owner.begin({ ...selection, chapterNumber: 2, uiActionNonce: 'duplicate', selectedDraftIds: [saved.id] })).toThrow('GENERATION_BATCH_RECOVERY_REQUIRED')
    const reopened = f.reopen()
    expect(reopened.readBatch(batch.batchId).currentChapterRunHandle).toEqual(next.handle)
    const resumed = await reopened.resume(next.handle)
    expect(resumed.handle.rootActionId).toBe(batch.rootHandle.rootActionId)
    expect(resumed.ledger?.physicalRequests).toBe(1)
  })
  it('saves all 1350 units and advances the batch after the single condense remains over target', async () => {
    const initial = `${'长'.repeat(1400)}。`, condensed = `${'缩'.repeat(1350)}。`
    const texts = [initial, condensed]
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: texts.shift()! })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch), inputs = [{ id: 'draft:target-units', text: '1000' }]
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
    const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 1000,
      uiActionNonce: 'oversized-batch', modelId: f.model.id, authorInputs: inputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate({ ...f, fixture: f, dispatch }, { ...f.begin, authorInputs: inputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const condense = await f.owner.execute({ handle: generated.run.handle, invocationNonce: 'draft:condense', task: { ...task, purpose: 'chapter-draft-condense' } })
    f.owner.composeVisible(generated.run.handle, [generated.raw.artifactId, condense.run.artifacts.at(-1)!.artifactId], textHash(condensed), DRAFT_VISIBLE_TEXT_VERSION)
    const request = { ...generated.request, expectedCompositionHash: textHash(condensed) }
    const saved = f.owner.commitDraft(request)
    expect(saved).toMatchObject({ content: condensed, contentHash: textHash(condensed) })
    expect(f.db.prepare('SELECT c.body,d.word_count FROM drafts d JOIN contents c ON c.id=d.content_id WHERE d.id=?').get(saved.id)).toEqual({ body: condensed, word_count: 1350 })
    const reopened = f.reopen()
    expect(reopened.commitDraft(request)).toEqual(saved)
    expect(reopened.readBatch(batch.batchId)).toMatchObject({ nextChapterNumber: 2, completedChapters: [{ draftId: saved.id, contentHash: textHash(condensed) }] })
    expect(reopened.readContext(generated.run.handle).attemptedPurposes).toEqual(['chapter-draft', 'chapter-draft-condense'])
    expect(f.db.prepare('SELECT COUNT(*) FROM drafts').pluck().get()).toBe(1)
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
  it('uses the selected STOP receipt even when the latest condense attempt fails', async () => {
    const initial = `${'长'.repeat(1400)}。`
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>()
      .mockImplementationOnce(async (_request, options) => {
        options.onVisible({ kind: 'delta', text: initial })
        return { finishReason: 'stop', usage: null }
      }).mockRejectedValueOnce(new Error('synthetic provider failure'))
    const f = fixture(dispatch)
    const generated = await generate({ ...f, fixture: f, dispatch }, { ...f.begin, authorInputs: [{ id: 'draft:target-units', text: '1000' }] })
    await f.owner.execute({ handle: generated.run.handle, invocationNonce: 'draft:condense', task: { ...task, purpose: 'chapter-draft-condense' } })
    expect(f.owner.commitDraft(generated.request).content).toBe(initial)
    expect(f.owner.readContext(generated.run.handle).attemptedPurposes).toEqual(['chapter-draft', 'chapter-draft-condense'])
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it.each(['auto_finalize', 'draft_review'] as const)('enforces the shared %s batch chapter limit in main before any budget', mode => {
    const f = drafting()
    const intent = (endChapter: number, uiActionNonce: string) => ({ mode, range: { startChapter: 3, endChapter }, targetUnits: 20,
      uiActionNonce, modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    expect(() => f.owner.beginBatch(intent(3 + MAX_BATCH_CHAPTERS, 'eleven'))).toThrow('GENERATION_BATCH_INTENT_INVALID')
    expect(f.db.prepare('SELECT COUNT(*) FROM generation_roots').pluck().get()).toBe(0)
    const accepted = f.owner.beginBatch(intent(2 + MAX_BATCH_CHAPTERS, 'ten'))
    expect(accepted.range).toEqual({ startChapter: 3, endChapter: 12 })
    expect(f.owner.read(accepted.rootHandle).ledger?.policy.maxPhysicalRequests).toBe(batchRootBudget(MAX_BATCH_CHAPTERS).maxPhysicalRequests)
  })
  it('scales a 10-chapter automatic batch root so minimum and typical usage finish, and still fails closed beyond it', async () => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode: 'auto_finalize', range: { startChapter: 1, endChapter: 10 }, targetUnits: 20,
      uiActionNonce: 'ten-chapter-batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const budget = batchRootBudget(10)
    expect(budget).toEqual({ maxPhysicalRequests: 80, maxTokenLiability: 5_242_880, maxOutputPerRequest: 32_768, maxActiveElapsedMs: 9_000_000 })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    expect(generated.run.ledger?.policy.maxPhysicalRequests).toBe(80)
    for (let request = 2; request <= 80; request++) {
      const result = await f.owner.execute({ handle: generated.run.handle, invocationNonce: `batch-request-${request}`, task: { ...task, purpose: 'chapter-draft-continuation' } })
      if ([40, 60, 80].includes(request)) expect(result.run.ledger?.physicalRequests).toBe(request)
    }
    await expect(f.owner.execute({ handle: generated.run.handle, invocationNonce: 'batch-request-81', task: { ...task, purpose: 'chapter-draft-continuation' } }))
      .rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
    expect(f.dispatch).toHaveBeenCalledTimes(80)
    expect(f.owner.begin({ ...f.begin, authorInputs, uiActionNonce: 'single' }).ledger?.policy.maxPhysicalRequests).toBe(MAIN_GENERATION_POLICY.budget.maxPhysicalRequests)
  }, 60_000)
  it('waits for the exact finalization postprocess before advancing an automatic batch', async () => {
    const f = drafting()
    const batch = f.owner.beginBatch({ mode: 'auto_finalize', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
      uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
    const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
    const saved = f.owner.commitDraft(generated.request)
    FinalizationRepository.commit({ finalizationId: 'finalization-one', draftId: saved.id, chapterNumber: 1, chapterTitle: '第一章', content: saved.content,
      contentHash: saved.contentHash, contentRevision: 1, targetFileName: '第一章.txt' })
    expect(f.owner.readBatch(batch.batchId)).toMatchObject({ nextChapterNumber: 1, completedChapters: [{ pendingFinalizationId: 'finalization-one' }] })
    FinalizationRepository.markPublished('finalization-one')
    expect(f.owner.readBatch(batch.batchId).nextChapterNumber).toBe(1)
    expect(() => f.owner.confirmBatchFinalization({ batchId: batch.batchId, chapterNumber: 1, finalizationId: 'finalization-one' })).toThrow('GENERATION_BATCH_FINALIZATION_REQUIRED')
    const post = PostProcessRepository.createRun({ triggerSourceType: 'chapter_finalize', triggerSourceId: '1', sourceLabel: '第一章',
      finalizedSource: { finalizationId: 'finalization-one', draftId: saved.id, chapterNumber: 1, contentHash: saved.contentHash },
      steps: [{ key: 'kb_import', label: '知识库', critical: true }, { key: 'chapter_notes', label: '章节笔记', critical: true }] })
    PostProcessRepository.markStepOk(post, 'kb_import')
    expect(f.owner.readBatch(batch.batchId).nextChapterNumber).toBe(1)
    PostProcessRepository.markStepOk(post, 'chapter_notes')
    expect(f.owner.confirmBatchFinalization({ batchId: batch.batchId, chapterNumber: 1, finalizationId: 'finalization-one' }).nextChapterNumber).toBeNull()
  })

  describe('运行侧页的可恢复列表由主进程一次算好（#536）', () => {
    const runIds = (items: readonly { view?: { handle: { runId: string } }; handle?: { runId: string }; batchId?: string }[]) =>
      items.map(item => item.batchId ?? item.view?.handle.runId ?? item.handle!.runId)
    it('列出未保存的单章候选和可续写的批次，不列批内单章与已写完的批次', async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
      const unsaved = await generate(f, { ...f.begin, uiActionNonce: 'unsaved', authorInputs })
      const open = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
        uiActionNonce: 'open-batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      const child = await generate(f, { ...f.begin, uiActionNonce: 'open-child', authorInputs, batchId: open.batchId, parentRootActionId: open.rootHandle.rootActionId })
      f.owner.commitDraft(child.request)
      const done = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 2, endChapter: 2 }, targetUnits: 20,
        uiActionNonce: 'done-batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      const doneChild = await generate(f, { ...f.begin, chapterNumber: 2, uiActionNonce: 'done-child', authorInputs, batchId: done.batchId, parentRootActionId: done.rootHandle.rootActionId })
      f.owner.commitDraft(doneChild.request)

      const list = f.reopen().listRecovery()
      expect(runIds(list.drafts)).toEqual([unsaved.run.handle.runId])
      expect(list.drafts[0]!.recovery).toMatchObject({ operation: 'chapter-draft', chapterNumber: 1, draftSave: { kind: 'absent' } })
      expect(list.batches.map(batch => [batch.batchId, batch.nextChapterNumber])).toEqual([[open.batchId, 2]])
      expect(list).toMatchObject({ planning: [], reviews: [], editors: [], partial: false })
    })
    it('来源已变、不能继续的批次不列；来源恢复后重新列出（#686）', async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
        uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      f.owner.commitDraft((await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })).request)
      const replacement = DraftRepository.create({ chapterNumber: 1, source: 'write', content: '作者创建的新版本。', wordCount: 9 })
      expect(f.owner.listRecovery()).toMatchObject({ batches: [], partial: false })
      DraftRepository.delete(replacement)
      expect(runIds(f.owner.listRecovery().batches)).toEqual([batch.batchId])
    })
    it('取消后续不上的批次不再列为可续（#686）', async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
        uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      const child = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
      const saved = f.owner.commitDraft(child.request)
      f.owner.cancel(child.run.handle)
      await expect(generate(f, { ...f.begin, chapterNumber: 2, uiActionNonce: 'next', authorInputs, batchId: batch.batchId,
        parentRootActionId: batch.rootHandle.rootActionId, selectedDraftIds: [saved.id] })).rejects.toThrow()
      expect(f.reopen().listRecovery()).toMatchObject({ batches: [], partial: false })
    })
    it('已保存的单章运行不列为可恢复，无论正文后来改没改过', async () => {
      const f = drafting()
      const current = await generate(f, { ...f.begin, uiActionNonce: 'current', authorInputs })
      f.owner.commitDraft(current.request)
      const changed = await generate(f, { ...f.begin, uiActionNonce: 'changed', authorInputs })
      const saved = f.owner.commitDraft(changed.request)
      DraftRepository.updateContent(saved.id, '作者修改后的当前正文。', 11)
      const unsaved = await generate(f, { ...f.begin, uiActionNonce: 'unsaved', authorInputs })
      const reopened = f.reopen()
      expect([current, changed].map(item => reopened.readContext(item.run.handle).draftSave.kind)).toEqual(['current', 'changed'])
      expect(runIds(reopened.listRecovery().drafts)).toEqual([unsaved.run.handle.runId])
    })
    it('「不再恢复」把单章运行和可续批次移出列表，重开项目也不回来，批次写过的章不再锁住；撤销后照常列出，生成记录不动（#686）', async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
      const unsaved = await generate(f, { ...f.begin, uiActionNonce: 'unsaved', authorInputs })
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
        uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      f.owner.commitDraft((await generate(f, { ...f.begin, uiActionNonce: 'child', authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })).request)
      const locked = () => new GenerationDraftEffects(f.fixture.db, new GenerationRunRepository(() => f.fixture.db)).unfinishedBatchChapters('project')
      expect(locked()).toEqual(new Set([1]))
      const records = () => [f.db.prepare('SELECT * FROM generation_attempts').all(), f.db.prepare('SELECT * FROM generation_artifacts').all()]
      const before = records()

      f.owner.setRecoveryAbandoned({ handle: unsaved.run.handle, abandoned: true })
      f.owner.setRecoveryAbandoned({ handle: batch.rootHandle, abandoned: true })
      expect(f.owner.listRecovery()).toMatchObject({ drafts: [], batches: [], partial: false })
      expect(locked()).toEqual(new Set())
      expect(records()).toEqual(before)

      f.owner.setRecoveryAbandoned({ handle: batch.rootHandle, abandoned: false })
      const list = f.reopen().listRecovery()
      expect(list).toMatchObject({ drafts: [], partial: false })
      expect(runIds(list.batches)).toEqual([batch.batchId])
      expect(locked()).toEqual(new Set([1]))
    })
    it('ADR-0030 跨记录认运行只看身份键：批次运行的 open_key 读得出但操作不是批量写稿，不列这个批次，写过的章也不锁', async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
        uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      f.owner.commitDraft((await generate(f, { ...f.begin, uiActionNonce: 'child', authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })).request)
      const [click, root] = JSON.parse(f.db.prepare('SELECT open_key FROM generation_runs WHERE run_id=?').pluck().get(batch.rootHandle.runId) as string) as [string, string]
      const parts = JSON.parse(click) as string[]
      parts[1] = 'chapter-draft'
      f.db.prepare('UPDATE generation_runs SET open_key=? WHERE run_id=?').run(JSON.stringify([JSON.stringify(parts), root]), batch.rootHandle.runId)
      expect(f.reopen().listRecovery().batches).toEqual([])
      expect(new GenerationDraftEffects(f.fixture.db, new GenerationRunRepository(() => f.fixture.db)).unfinishedBatchChapters('project')).toEqual(new Set())
    })
    const twoBatches = async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
      const batchOf = (chapter: number) => f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: chapter, endChapter: chapter }, targetUnits: 20,
        uiActionNonce: `batch-${chapter}`, modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      const damaged = batchOf(1), healthy = batchOf(2)
      const child = await generate(f, { ...f.begin, uiActionNonce: 'child', authorInputs, batchId: damaged.batchId, parentRootActionId: damaged.rootHandle.rootActionId })
      f.owner.commitDraft(child.request)
      return { f, damaged, healthy, child }
    }
    it('ADR-0030 静止批次里一章的绑定读不出：批次历史只略过这一批，别的批次照常列出', async () => {
      const { f, damaged, healthy, child } = await twoBatches()
      f.db.prepare("UPDATE generation_runs SET binding_json='{坏' WHERE run_id=?").run(child.run.handle.runId)
      expect(f.owner.listBatches().map(batch => batch.batchId)).toEqual([healthy.batchId])
      expect(() => f.owner.readBatch(damaged.batchId)).toThrow('GENERATION_LEDGER_UNREADABLE')
    })
    it('ADR-0030 静止批次的根绑定读不出：恢复列表不列它，并标部分读不出', async () => {
      const { f, damaged } = await twoBatches()
      f.db.prepare("UPDATE generation_runs SET binding_json='{坏' WHERE run_id=?").run(damaged.rootHandle.runId)
      expect(f.owner.listRecovery()).toMatchObject({ partial: true })
    })
    it('放弃的批次接着写出下一章，重新列为可续、写过的章重新锁住（#686）', async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章'),(3,'第三章')")
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 3 }, targetUnits: 20,
        uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      const first = f.owner.commitDraft((await generate(f, { ...f.begin, uiActionNonce: 'child', authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })).request)
      f.owner.setRecoveryAbandoned({ handle: batch.rootHandle, abandoned: true })
      expect(f.owner.listRecovery().batches).toEqual([])

      f.owner.commitDraft((await generate(f, { ...f.begin, chapterNumber: 2, uiActionNonce: 'next', authorInputs, batchId: batch.batchId,
        parentRootActionId: batch.rootHandle.rootActionId, selectedDraftIds: [first.id] })).request)
      expect(f.reopen().listRecovery().batches.map(item => [item.batchId, item.nextChapterNumber])).toEqual([[batch.batchId, 3]])
      expect(new GenerationDraftEffects(f.fixture.db, new GenerationRunRepository(() => f.fixture.db)).unfinishedBatchChapters('project')).toEqual(new Set([1, 2]))
    })
    it('放弃前已开的下一章经续跑写出文字，批次回到可续、写过的章重新锁住（#686）', async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章'),(3,'第三章')")
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 3 }, targetUnits: 20,
        uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      const first = f.owner.commitDraft((await generate(f, { ...f.begin, uiActionNonce: 'child', authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })).request)
      const next = f.owner.begin({ ...f.begin, chapterNumber: 2, uiActionNonce: 'next', authorInputs, batchId: batch.batchId,
        parentRootActionId: batch.rootHandle.rootActionId, selectedDraftIds: [first.id] })
      f.owner.setRecoveryAbandoned({ handle: batch.rootHandle, abandoned: true })
      expect(f.owner.listRecovery().batches).toEqual([])

      const locked = () => new GenerationDraftEffects(f.fixture.db, new GenerationRunRepository(() => f.fixture.db)).unfinishedBatchChapters('project')
      expect(locked()).toEqual(new Set())

      const owner = f.reopen(), resumed = await owner.resume(next.handle)
      expect((await owner.execute({ handle: resumed.handle, invocationNonce: 'next', task })).run.artifacts[0]?.text).toBeTruthy()
      expect(runIds(owner.listRecovery().batches)).toEqual([batch.batchId])
      expect(locked()).toEqual(new Set([1]))
    })
    it('放弃后写出新文字才重新列出；重启后没落盘的尾段消失、内容变少不算（#686）', async () => {
      const f = drafting()
      const run = (await generate(f, { ...f.begin, uiActionNonce: 'run', authorInputs })).run.handle
      f.owner.setRecoveryAbandoned({ handle: run, abandoned: true })
      expect(f.owner.listRecovery().drafts).toEqual([])
      await f.owner.execute({ handle: run, invocationNonce: 'more', task })
      expect(runIds(f.owner.listRecovery().drafts)).toEqual([run.runId])

      f.db.exec("CREATE TRIGGER reject_snapshot BEFORE UPDATE OF artifact_json ON generation_artifacts BEGIN SELECT RAISE(FAIL,'synthetic disk failure'); END")
      const tail = await f.owner.execute({ handle: run, invocationNonce: 'tail', task })
      f.db.exec('DROP TRIGGER reject_snapshot')
      expect(tail.run.unsavedTails?.[0]?.text.trim()).toBeTruthy()
      f.owner.setRecoveryAbandoned({ handle: run, abandoned: true })
      expect(f.owner.listRecovery().drafts).toEqual([])
      const close = f.owner.suspendForProjectClose
      f.owner.suspendForProjectClose = () => {
        try { close() } catch (error) { if (!(error instanceof Error && error.message === 'GENERATION_UNSAVED_TAIL_PRESENT')) throw error }
      }
      const reopened = f.reopen()
      expect(reopened.listRecovery().drafts).toEqual([])
      reopened.setRecoveryAbandoned({ handle: run, abandoned: false })
      expect(reopened.listRecovery().drafts.map(item => item.view.unsavedTails ?? [])).toEqual([[]])
    })
    it('尾段对不回尝试行时跳过它，不当作哪个运行的尾段', async () => {
      const f = drafting()
      const saved = await generate(f, { ...f.begin, uiActionNonce: 'saved', authorInputs })
      f.db.exec("CREATE TRIGGER reject_snapshot BEFORE UPDATE OF artifact_json ON generation_artifacts BEGIN SELECT RAISE(FAIL,'synthetic disk failure'); END")
      const tail = await f.owner.execute({ handle: saved.run.handle, invocationNonce: 'second', task })
      f.db.exec('DROP TRIGGER reject_snapshot')
      f.owner.commitDraft(saved.request)
      const orphan = tail.run.unsavedTails![0]!.attemptId
      f.db.pragma('foreign_keys = OFF')
      f.db.prepare('DELETE FROM generation_artifacts WHERE attempt_id=?').run(orphan)
      f.db.prepare('DELETE FROM generation_attempts WHERE attempt_id=?').run(orphan)
      f.db.pragma('foreign_keys = ON')
      expect(f.owner.listRecovery()).toMatchObject({ drafts: [], partial: false })
    })
    it('已保存的单章运行还有没落盘的正文时仍列出，尾段可复制', async () => {
      const f = drafting()
      const saved = await generate(f, { ...f.begin, uiActionNonce: 'saved', authorInputs })
      f.db.exec("CREATE TRIGGER reject_snapshot BEFORE UPDATE OF artifact_json ON generation_artifacts BEGIN SELECT RAISE(FAIL,'synthetic disk failure'); END")
      const tail = await f.owner.execute({ handle: saved.run.handle, invocationNonce: 'second', task })
      expect(tail.run.unsavedTails?.[0]?.text.trim()).toBeTruthy()
      f.db.exec('DROP TRIGGER reject_snapshot')
      f.owner.commitDraft(saved.request)
      const list = f.owner.listRecovery()
      expect(runIds(list.drafts)).toEqual([saved.run.handle.runId])
      expect(list.drafts[0]!.view.unsavedTails?.[0]?.text).toBe(tail.run.unsavedTails?.[0]?.text)
    })
    it('别的运行有尾段时，不读其余已保存运行的视图', async () => {
      const f = drafting()
      const other = await generate(f, { ...f.begin, uiActionNonce: 'other', authorInputs })
      f.owner.commitDraft(other.request)
      const tailed = await generate(f, { ...f.begin, uiActionNonce: 'tailed', authorInputs })
      f.db.exec("CREATE TRIGGER reject_snapshot BEFORE UPDATE OF artifact_json ON generation_artifacts BEGIN SELECT RAISE(FAIL,'synthetic disk failure'); END")
      await f.owner.execute({ handle: tailed.run.handle, invocationNonce: 'second', task })
      f.db.exec('DROP TRIGGER reject_snapshot')
      const readRunView = GenerationRunRepository.prototype.readRunView
      const spy = vi.spyOn(GenerationRunRepository.prototype, 'readRunView').mockImplementation(function (this: GenerationRunRepository, runId: string) {
        if (runId === other.run.handle.runId) throw new Error('unrelated saved run view read')
        return readRunView.call(this, runId)
      })
      try {
        const list = f.owner.listRecovery()
        expect(runIds(list.drafts)).toEqual([tailed.run.handle.runId])
        expect(list.partial).toBe(false)
      } finally { spy.mockRestore() }
    })
    it('列出被取消的单章候选；只发出请求、没写出字的不列', async () => {
      const f = drafting()
      const cancelled = await generate(f, { ...f.begin, uiActionNonce: 'cancelled', authorInputs })
      f.owner.cancel(cancelled.run.handle)
      const empty = f.owner.begin({ ...f.begin, uiActionNonce: 'empty', authorInputs })
      f.owner.cancel(empty.handle)
      const list = f.reopen().listRecovery()
      expect(runIds(list.drafts)).toEqual([cancelled.run.handle.runId])
      expect(list.drafts[0]!.view.status).toBe('cancelled')
    })
    it('列出没写完的情节大纲恢复稿', async () => {
      const f = fixture(vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => ({ finishReason: null, usage: null })))
      const run = f.owner.begin(outlineSelection(f, 3))
      await f.owner.execute({ handle: run.handle, invocationNonce: 'unknown', task: outlineTask(f.owner.read(run.handle).plotOutline!) })
      const list = f.reopen().listRecovery()
      expect(runIds(list.planning)).toEqual([run.handle.runId])
      expect(list.planning[0]!.plotOutlineRecovery).toBeDefined()
    })
    it('generation:list 只给身份、状态与操作类型，新的在前，不带候选全文', async () => {
      const f = drafting()
      const first = await generate(f, { ...f.begin, uiActionNonce: 'first', authorInputs })
      const second = await generate(f, { ...f.begin, uiActionNonce: 'second', authorInputs })
      f.owner.cancel(second.run.handle)
      const reopened = f.reopen()
      expect(reopened.list(['chapter-draft'])).toEqual([
        { handle: second.run.handle, status: 'cancelled', operation: 'chapter-draft' },
        { handle: first.run.handle, status: 'paused', operation: 'chapter-draft' },
      ])
      expect(JSON.stringify(reopened.list(['chapter-draft']))).not.toContain(draftText)
    })
    it('#702 运行索引：时钟回拨时仍按记下的创建时间排，点击身份读不出的运行照样列出和恢复', async () => {
      const f = drafting()
      const first = await generate(f, { ...f.begin, uiActionNonce: 'first', authorInputs })
      const second = await generate(f, { ...f.begin, uiActionNonce: 'second', authorInputs })
      f.db.prepare('UPDATE generation_runs SET created_at_ms=1 WHERE run_id=?').run(second.run.handle.runId)
      f.db.prepare("UPDATE generation_runs SET open_key='{坏' WHERE run_id=?").run(first.run.handle.runId)
      const reopened = f.reopen()
      const newestFirst = [first.run.handle.runId, second.run.handle.runId]
      expect(reopened.list(['chapter-draft']).map(run => run.handle.runId)).toEqual(newestFirst)
      expect(reopened.listRecovery().drafts.map(draft => draft.view.handle.runId)).toEqual(newestFirst)
    })
    it('#702 generation:list 只读调用方要的操作', async () => {
      const f = drafting()
      await generate(f, { ...f.begin, uiActionNonce: 'first', authorInputs })
      const reopened = f.reopen()
      expect(reopened.list(['generate-plot-outline'])).toEqual([])
      expect(() => reopened.list([])).toThrow('GENERATION_LIST_OPERATIONS_INVALID')
    })
    it('一条生成尝试的收据坏成不是 JSON 时，其余单章候选照常列出，只标部分读取失败', async () => {
      const f = drafting()
      const broken = await generate(f, { ...f.begin, uiActionNonce: 'broken-receipt', authorInputs })
      const intact = await generate(f, { ...f.begin, uiActionNonce: 'intact-receipt', authorInputs })
      f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
        uiActionNonce: 'batch-beside-bad-receipt', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      f.db.prepare("UPDATE generation_attempts SET usage_receipt_json='{坏收据' WHERE run_id=?").run(broken.run.handle.runId)
      const list = f.reopen().listRecovery()
      expect(runIds(list.drafts)).toEqual([intact.run.handle.runId])
      expect(list.partial).toBe(true)
    })
    it('一条不属于任何批次的坏收据不挡住可续写的批次，只标部分读取失败', async () => {
      const f = drafting()
      f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章')")
      const batches = [1, 2].map(chapter => f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: chapter, endChapter: chapter }, targetUnits: 20,
        uiActionNonce: `batch-${chapter}`, modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] }))
      const broken = await generate(f, { ...f.begin, uiActionNonce: 'broken-single', authorInputs })
      f.db.prepare("UPDATE generation_attempts SET usage_receipt_json='{坏收据' WHERE run_id=?").run(broken.run.handle.runId)
      const reopened = f.reopen(), list = reopened.listRecovery()
      expect(list.batches.map(batch => batch.batchId).sort()).toEqual(batches.map(batch => batch.batchId).sort())
      expect(list.partial).toBe(true)
      expect(reopened.readBatch(batches[0]!.batchId).batchId).toBe(batches[0]!.batchId)
    })
    it('批次已提交一章的收据坏了：封存后这一批不再列出，恢复列表仍标部分读取失败', async () => {
      const f = drafting()
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
        uiActionNonce: 'batch-with-bad-commit', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      const generated = await generate(f, { ...f.begin, authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
      f.owner.commitDraft(generated.request)
      f.db.prepare("UPDATE generation_attempts SET usage_receipt_json='{坏收据' WHERE run_id=?").run(generated.run.handle.runId)
      const list = f.reopen().listRecovery()
      expect(list.batches).toEqual([])
      expect(list.partial).toBe(true)
      expect(() => f.reopen().readBatch(batch.batchId)).toThrow('GENERATION_LEDGER_UNREADABLE')
    })
    it('只有一批未完成批次的绑定坏了：恢复列表标部分读取失败', async () => {
      const f = drafting()
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
        uiActionNonce: 'batch-with-bad-binding', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      f.db.prepare("UPDATE generation_runs SET binding_json='{坏' WHERE run_id=?").run(batch.batchId)
      const list = f.reopen({ crashed: true }).listRecovery()
      expect(list.batches).toEqual([])
      expect(list.partial).toBe(true)
    })
    it('一个运行读不出时照常列出其余运行，并标出部分读取失败', async () => {
      const f = drafting()
      const broken = await generate(f, { ...f.begin, uiActionNonce: 'broken', authorInputs })
      const intact = await generate(f, { ...f.begin, uiActionNonce: 'intact', authorInputs })
      f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.sourceManifest.policy.version','unknown-policy') WHERE run_id=?").run(broken.run.handle.runId)
      const list = f.reopen().listRecovery()
      expect(runIds(list.drafts)).toEqual([intact.run.handle.runId])
      expect(list.partial).toBe(true)
    })
  })

  describe('恢复只看没结束的运行（#702）', () => {
    const runIds = (items: readonly { view: { handle: { runId: string } } }[]) => items.map(item => item.view.handle.runId)
    const reviewPrompt = '检查冻结正文'
    const report = JSON.stringify({ summary: '检查完成', items: [{ category: '表达', severity: 'warning', description: '补充动作细节', quote: '林岚' }] })
    function reviewing() {
      const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
        options.onVisible({ kind: 'delta', text: JSON.stringify(request).includes(reviewPrompt) ? report : `${draftText}\n点我继续生成后续内容` })
        return { finishReason: 'stop', usage: null }
      })
      const f = fixture(dispatch)
      return { ...f, fixture: f, dispatch }
    }
    async function savedChapter(f: ReturnType<typeof reviewing>, index: number) {
      const draft = await generate(f, { ...f.begin, uiActionNonce: `draft-${index}`, authorInputs })
      const saved = f.owner.commitDraft(draft.request)
      const prepared = f.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: saved.id, authorInputs: [], uiLocale: 'zh-CN',
        expectedDraft: { chapterNumber: 1, version: saved.version, status: 'draft', contentHash: textHash(saved.content) } })
      const view = f.owner.begin({ operation: 'review-chapter', uiActionNonce: `review-${index}`, modelId: f.model.id, chapterNumber: 1,
        selectedDraftIds: [saved.id], selectedFinalizedDraftIds: [], promptKeys: ['consistency_check'], skillStages: ['review'], output: 'structured-data',
        reviewRevisionContextId: prepared.contextId, authorInputs: [{ id: 'review-revision-context', text: JSON.stringify(prepared.context) }] })
      f.owner.bindMaterialDecision(view.handle, { version: 1, verdict: 'admitted', promptHash: textHash(reviewPrompt),
        capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1', admittedUnits: 0 }, coverage: { required: 0, included: 0, complete: true }, included: [], omitted: [] })
      const executed = await f.owner.execute({ handle: view.handle, invocationNonce: 'review',
        task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: reviewPrompt }] } })
      const artifact = executed.run.artifacts.at(-1)!
      const review = { contextId: prepared.contextId, handle: view.handle, artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } }
      f.owner.commitReview(review)
      return { draft, review }
    }
    async function book(chapters: number) {
      const f = reviewing(), saved = []
      for (let index = 1; index <= chapters; index++) saved.push(await savedChapter(f, index))
      const unsaved = await generate(f, { ...f.begin, uiActionNonce: 'unsaved', authorInputs })
      const owner = f.reopen()
      const savedRuns = saved.flatMap(item => [item.draft.run.handle, item.review.handle])
      const db = f.fixture.db
      const known = new Set(db.prepare('SELECT run_id FROM generation_runs UNION SELECT root_action_id FROM generation_roots').pluck().all() as string[])
      const measure = <T>(action: () => T) => {
        const { result, executions } = recordExecutions(db, action)
        const reads = bindingReads(executions, known)
        return { result, counts: countBySource(executions), reads,
          onSaved: reads.filter(read => read.keys === 'all' || savedRuns.some(handle => read.keys !== 'all' && (read.keys.has(handle.runId) || read.keys.has(handle.rootActionId))))
            .map(read => read.source) }
      }
      return { db, owner, unsaved, measure }
    }
    it('已保存的审稿、写稿各 3 条与各 12 条时，恢复列表、蓝图恢复、运行列表、启动恢复执行的语句相同，读绑定的语句都不落在已保存的运行上', async () => {
      const [small, large] = [await book(3), await book(12)]
      const calls = (b: Awaited<ReturnType<typeof book>>) => ({
        recovery: b.measure(() => b.owner.listRecovery()),
        blueprint: b.measure(() => b.owner.findBlueprintRecovery()),
        list: b.measure(() => [b.owner.list(['legacy-character-roster-repair']), b.owner.list(['plot-tree-snapshot', 'narrative-thread-plan-candidate', 'narrative-thread-event-candidate'])]),
        startup: b.measure(() => new GenerationRunRepository(() => b.db).recoverInterrupted()),
      })
      const [a, b] = [calls(small), calls(large)]
      for (const [book, measured] of [[small, a], [large, b]] as const) {
        expect(runIds(measured.recovery.result.drafts)).toEqual([book.unsaved.run.handle.runId])
        expect(measured.recovery.result).toMatchObject({ reviews: [], planning: [], editors: [], batches: [], partial: false })
        expect(measured.recovery.reads.some(read => read.keys !== 'all' && read.keys.has(book.unsaved.run.handle.runId))).toBe(true)
      }
      for (const name of ['recovery', 'blueprint', 'list', 'startup'] as const) {
        expect({ [name]: b[name].counts }).toEqual({ [name]: a[name].counts })
        expect({ [name]: b[name].onSaved }).toEqual({ [name]: [] })
      }
    })
    it.each(['审稿', '写稿'] as const)('已保存的%s运行证据对不上：恢复列表不再标部分读不出，条目不变；读写这条运行照旧报错', async kind => {
      const f = reviewing(), { draft, review } = await savedChapter(f, 1)
      const unsaved = await generate(f, { ...f.begin, uiActionNonce: 'unsaved', authorInputs })
      if (kind === '审稿') f.fixture.db.prepare("UPDATE contents SET body=body||'（外部改动）' WHERE id=(SELECT content_id FROM reviews)").run()
      else f.fixture.db.prepare("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.draftCommit.contentHash',?) WHERE run_id=? AND json_type(usage_receipt_json,'$.draftCommit') IS NOT NULL")
        .run('0'.repeat(64), draft.run.handle.runId)
      const owner = f.reopen(), list = owner.listRecovery()
      expect(runIds(list.drafts)).toEqual([unsaved.run.handle.runId])
      expect(list).toMatchObject({ reviews: [], partial: false })
      if (kind === '审稿') expect(() => owner.commitReview(review)).toThrow('GENERATION_REVIEW_RECEIPT_INVALID')
      else expect(() => owner.commitDraft(draft.request)).toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    })
    it('收据里的写稿标记是 null：和读写稿效果的地方一样按没保存算，照旧列出', async () => {
      const f = reviewing(), { draft } = await savedChapter(f, 1)
      const unsaved = await generate(f, { ...f.begin, uiActionNonce: 'unsaved', authorInputs })
      f.fixture.db.prepare("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.draftCommit',json('null')) WHERE run_id=? AND json_type(usage_receipt_json,'$.draftCommit')='object'")
        .run(draft.run.handle.runId)
      expect(runIds(f.reopen().listRecovery().drafts)).toEqual([unsaved.run.handle.runId, draft.run.handle.runId])
    })
    it.each(['attempt_json', 'usage_receipt_json'] as const)('已保存运行的尝试 %s 读不出：重开后启动恢复与恢复列表照常', async column => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const f = reviewing(), { draft } = await savedChapter(f, 1)
      const unsaved = await generate(f, { ...f.begin, uiActionNonce: 'unsaved', authorInputs })
      f.fixture.db.prepare(`UPDATE generation_attempts SET ${column}='{坏' WHERE run_id=?`).run(draft.run.handle.runId)
      const owner = f.reopen({ crashed: true })
      expect(runIds(owner.listRecovery().drafts)).toEqual([unsaved.run.handle.runId])
      expect(() => new GenerationRunRepository(() => f.fixture.db).recoverInterrupted()).not.toThrow()
    })
  })
})

it('rejects an empty begin prompt selection without creating a run or dispatching', () => {
  const dispatch = vi.fn(), f = fixture(dispatch)
  expect(() => f.owner.begin({ ...f.begin, promptKeys: [] })).toThrow('GENERATION_BEGIN_INVALID')
  expect(f.owner.list(['chapter-draft'])).toHaveLength(0)
  expect(dispatch).not.toHaveBeenCalled()
})
it('refuses resume after selected template bytes change across a real reopen', async () => {
  const dispatch = vi.fn(), f = fixture(dispatch), view = f.owner.begin(f.begin)
  const prompts = path.join(f.root, 'project', 'prompts')
  fs.mkdirSync(prompts, { recursive: true })
  fs.writeFileSync(path.join(prompts, 'first_chapter_draft.zh-CN.json'), JSON.stringify({ key: 'first_chapter_draft', writingLanguage: 'zh-CN', content: '作者修改后的模板' }))
  const reopened = f.reopen()
  await expect(reopened.resume(view.handle)).rejects.toThrow('GENERATION_RECOVERY_UNAUTHORIZED')
  expect(reopened.read(view.handle).handle.epoch).toBe('epoch-1')
  expect(dispatch).not.toHaveBeenCalled()
})
describe('恢复稿生成之后来源改过，点继续时告诉作者真正的原因', () => {
  const draftCandidate = async () => {
    const f = fixture(async (_request, options) => { options.onVisible({ kind: 'delta', text: '雾钟提前一刻响起。' }); return { finishReason: 'stop', usage: null } })
    const view = f.owner.begin(f.begin)
    await f.owner.execute({ handle: view.handle, invocationNonce: 'draft', task })
    return { f, view }
  }
  it.each([
    ['本章蓝图', (f: ReturnType<typeof fixture>) => f.db.exec("UPDATE blueprints SET title='作者改过的第一章' WHERE chapter_number=1")],
    ['作品设定', (f: ReturnType<typeof fixture>) => f.db.exec("UPDATE project_core SET global_guidance='作者更新规则'")],
    ['模型设置', (f: ReturnType<typeof fixture>) => { f.model.modelName = 'gpt-4.1-mini' }],
  ])('%s改过', async (_edit, edit) => {
    const { f, view } = await draftCandidate()
    edit(f)
    const owner = f.reopen()
    let failure: unknown
    try { await owner.resume(view.handle) } catch (error) { failure = error }
    expect(failure).toHaveProperty('message', 'GENERATION_RECOVERY_UNAUTHORIZED')
    const zh = displayedErrorMessage(shown('zh-CN'), failure), en = displayedErrorMessage(shown('en-US'), failure)
    expect(isRegisteredErrorCode(failure)).toBe(true)
    expect(zh).toContain('蓝图'); expect(zh).toContain('设定'); expect(zh).toContain('「不再恢复」')
    expect(en).toMatch(/blueprint/i); expect(en).toMatch(/setting/i); expect(en).toContain('“Dismiss”')
  })
  it('来源没变时照常继续', async () => {
    const { f, view } = await draftCandidate()
    const resumed = await f.reopen().resume(view.handle)
    expect(resumed.handle.runId).toBe(view.handle.runId)
    expect([...resumed.artifacts, ...(resumed.candidates ?? [])].map(item => item.text)).toEqual(['雾钟提前一刻响起。'])
  })
})

it('uses one OpenCode conversation header across attempts and changes it for independent roots',async()=>{
 const f=fixture(), fetch=syntheticStream()
 f.model.baseUrl='https://opencode.ai/zen/go/v1'
 const run=f.owner.begin(f.begin)
 await f.owner.execute({handle:run.handle,invocationNonce:'one',task})
 await f.owner.execute({handle:run.handle,invocationNonce:'two',task})
 const other=f.owner.begin({...f.begin,uiActionNonce:'independent-conversation'})
 await f.owner.execute({handle:other.handle,invocationNonce:'one',task})
 expect(fetch.mock.calls.map(([,options])=>(options.headers as Record<string,string>)['x-opencode-session']))
   .toEqual([run.handle.rootActionId,run.handle.rootActionId,other.handle.rootActionId])
})
it('恢复稿只含一次已接受的第 1 章，不再预留第 2 章的空标题',async()=>{
 const f=fixture(async(_r,o)=>{o.onVisible({kind:'delta',text:outlineEntry(1)});return {finishReason:'stop',usage:null}})
 const run=f.owner.begin(outlineSelection(f,2))
 await f.owner.execute({handle:run.handle,invocationNonce:'first',task:outlineTask(run.plotOutline!)})
 acceptOutline(f.owner,run.handle)
 const recovery=f.owner.readContext(run.handle).plotOutlineRecovery!
 expect(recovery.draft.split(outlineEntry(1))).toHaveLength(2)
 expect(recovery.draft).not.toContain('## 第2章')
})

describe('next chapter after editing a reviewed batch draft (#438)', () => {
  it('saves the next chapter when an earlier draft was edited before the author finalized the chain', async () => {
    const outline = '前驱：信已送到；行动：读信；结果：获知消息。'
    const base = '原目标：读信。'
    const decision = { version: 1 as const, verdict: 'admitted' as const,
      promptHash: textHash(base), shortOutlinePromptHash: textHash('短细纲输入'),
      capacity: { maxInputUnits: 8000, methodVersion: 'utf8-bytes-v1' as const, admittedUnits: 1 },
      coverage: { required: 1, included: 1, complete: true }, included: [{ sourceId: 'author:required', revision: 1, contentHash: 'a'.repeat(64), category: 'author' as const, required: true, units: 1 }], omitted: [] }
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>()
    const f = fixture(dispatch)
    f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'第二章'),(3,'第三章')")
    const finalize = (draftId: number, chapterNumber: number, content: string) => FinalizationRepository.commit({
      finalizationId: `finalization-${chapterNumber}`, draftId, chapterNumber, chapterTitle: `第${chapterNumber}章`, content,
      contentHash: textHash(content), contentRevision: 1, targetFileName: `chapter-${chapterNumber}.md` })
    const first = DraftRepository.create({ chapterNumber: 1, source: 'write', content: '第一章原稿。', wordCount: 6 })
    const second = DraftRepository.create({ chapterNumber: 2, source: 'write', content: '第二章原稿。', wordCount: 6,
      sourceDependencies: [{ kind: 'candidate', draftId: first, contentHash: textHash('第一章原稿。') }] })
    DraftRepository.updateContent(first, '第一章作者改过的稿。', 10)
    finalize(first, 1, '第一章作者改过的稿。')
    finalize(second, 2, '第二章原稿。')

    const prose = '第三章清晨，林岚带着昨日的线索走向城门。'
    for (const text of [`第3章：${outline}`, prose]) dispatch.mockImplementationOnce(async (_request, options) => {
      options.onVisible({ kind: 'delta', text })
      return { finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30,
        reasoningTokens: null, accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true } }
    })
    const run = f.owner.begin({ ...f.begin, chapterNumber: 3, uiActionNonce: 'chapter-3', materialDecision: decision,
      selectedFinalizedDraftIds: [first, second], selectedBlueprintChapterNumbers: [3], authorInputs: [{ id: 'draft:target-units', text: '20' }] })
    await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: { purpose: DRAFT_SHORT_OUTLINE_PURPOSE,
      output: 'visible-text' as const, messages: [{ role: 'user' as const, content: '短细纲输入' }] } })
    const drafted = await f.owner.execute({ handle: run.handle, invocationNonce: 'prose', task: { ...task,
      messages: [{ role: 'user' as const, content: `${base}\n\n${draftShortOutlineBlock('zh-CN', `第3章：${outline}`)}` }] } })
    const visible = sanitizeDraftText(drafted.outcome.content)
    f.owner.composeVisible(run.handle, [drafted.outcome.receipt.visibleArtifact.artifactId], textHash(visible), DRAFT_VISIBLE_TEXT_VERSION)

    const saved = f.owner.commitDraft({ handle: run.handle, chapterNumber: 3, source: 'write', expectedCompositionHash: textHash(visible) })
    expect(saved.content).toBe(prose)
    expect(DraftRepository.getMeta(saved.id)?.dependenciesStale).toBe(false)
  })
})

describe('大纲恢复稿是否已写进正式大纲', () => {
  it.each([['正常保存过', true, false], ['正式保存被拒', false, false], ['重写正式大纲里已有的章、正式保存被拒', false, true]] as const)('一批写完后来源变了（%s）：恢复稿如实标出这一批是否已在正式大纲里', async (_case, save, rewrite) => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      const chapter = Number((request as { task: GenerationTask }).task.purpose.split(':')[2])
      options.onVisible({ kind: 'delta', text: outlineEntry(chapter) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    f.db.prepare('UPDATE project_core SET total_chapters=?').run(1)
    if (rewrite) f.db.prepare('UPDATE project_core SET synopsis=?').run(renderPlotOutlineSynopsis('## 第1章：旧的一夜\n林岚第一次到旧港。', 1, { totalChapters: 1, writingLanguage: 'zh-CN' }))
    const run = f.owner.begin(outlineSelection(f, 1))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'outline-1', task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    acceptOutline(f.owner, run.handle)
    const progress = f.owner.readContext(run.handle).plotOutline!
    const synopsis = renderPlotOutlineRange(progress.composition!.text, progress.range, progress.sourceExpected)
    if (save) f.db.transaction(() => f.owner.assertSynopsisCommit(run.handle, synopsis, progress.sourceExpected)
      || ProjectCoreRepository.commitSynopsis({ synopsis, expected: progress.sourceExpected, generationRunHandle: run.handle }, f.db)).immediate()
    f.db.exec("UPDATE project_core SET premise='作者已修改前提' WHERE id='main'")
    const context = f.owner.readContext(run.handle)
    expect(context.plotOutline!.cursor).toEqual({ kind: 'complete' })
    expect(context.plotOutlineRecovery).toMatchObject({ writeState: { kind: 'blocked', reason: 'source-changed' }, saved: null, inFormalOutline: save })
    expect(f.owner.listRecovery().planning.map(item => item.handle.runId)).toEqual(save ? [] : [run.handle.runId])
  })
})

describe('local model file path as the model name', () => {
  it.each([
    ['D:\\models\\qwen.gguf', 'qwen.gguf'],
    ['\\\\server\\share\\m.gguf', 'm.gguf'],
    ['file:///Users/x/model.gguf', 'model.gguf'],
    ['//server/share/m.gguf', 'm.gguf'],
  ])('generates with %s sent as is and records only %s', async (modelName, fileName) => {
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).model)
      return { ok: true, body: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '正文。' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`))
        controller.close()
      } }) }
    }))
    const f = fixture()
    Object.assign(f.model, { name: '', provider: 'custom', baseUrl: 'http://127.0.0.1:8080/v1', modelName })
    const run = f.owner.begin(f.begin)
    expect((await f.owner.execute({ handle: run.handle, invocationNonce: 'first', task })).outcome).toMatchObject({ status: 'completed', content: '正文。' })
    const owner = f.reopen(), resumed = await owner.resume(run.handle)
    expect((await owner.execute({ handle: resumed.handle, invocationNonce: 'second', task })).outcome).toMatchObject({ status: 'completed' })
    expect(sent).toEqual([modelName, modelName])
    const stored = f.db.prepare('SELECT binding_json FROM generation_runs').pluck().all() as string[]
    expect(stored.map(json => JSON.parse(json).sourceManifest.modelReceipt.modelName)).toEqual(stored.map(() => fileName))
    expect(stored.join('')).not.toMatch(/models|server|share|Users|file:/)
    expect(f.db.prepare('SELECT model_name FROM llm_calls').pluck().all()).toEqual([fileName, fileName])
  })
  it('resumes a run whose binding recorded //server/share/m.gguf verbatim before the upgrade', async () => {
    const modelName = '//server/share/m.gguf', sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).model)
      return { ok: true, body: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '正文。' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`))
        controller.close()
      } }) }
    }))
    const f = fixture()
    Object.assign(f.model, { provider: 'custom', baseUrl: 'http://127.0.0.1:8080/v1', modelName })
    const run = f.owner.begin(f.begin)
    const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, item]) => [k, sorted(item)])) : v
    const binding = JSON.parse(f.db.prepare('SELECT binding_json FROM generation_runs WHERE run_id=?').pluck().get(run.handle.runId) as string)
    binding.sourceManifest.modelReceipt.modelName = modelName
    binding.fingerprint.modelLeaseRevision = textHash(JSON.stringify(sorted(binding.sourceManifest.modelReceipt)))
    f.db.prepare('UPDATE generation_runs SET binding_json=? WHERE run_id=?').run(JSON.stringify(binding), run.handle.runId)
    const owner = f.reopen(), resumed = await owner.resume(run.handle)
    expect((await owner.execute({ handle: resumed.handle, invocationNonce: 'after-upgrade', task })).outcome).toMatchObject({ status: 'completed' })
    expect(sent).toEqual([modelName])
  })
})

describe('规划恢复稿是否还列为可恢复（#608）', () => {
  const raw = '{"blueprints":[{"chapterNumber":1,"title":"未完'
  const selection = (f: ReturnType<typeof fixture>, from: number, to: number, nonce: string): BeginGenerationRequest => ({
    operation: 'chapter-blueprint-directory', uiActionNonce: nonce, modelId: f.model.id,
    selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: Array.from({ length: to }, (_, index) => index + 1),
    promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data', authorInputs: [
      { id: 'planning:target-units', text: '700' }, { id: 'directory:pacing-guidance', text: '' },
      { id: 'directory:author-config', text: '{"totalChapters":6}' },
      { id: 'directory:requested-range', text: JSON.stringify({ mode: from === 1 ? 'full' : 'append', startChapter: from, endChapter: to }) },
    ] })
  const rows = (from: number, to: number, keyEvents = '角色发现关键线索') => Array.from({ length: to - from + 1 }, (_, index) => ({ chapterNumber: from + index,
    title: `第${from + index}章`, role: '推进', purpose: '寻找线索', keyEvents, characters: [], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '' }))
  const directoryTask = { ...task, purpose: 'chapter-blueprint-directory', output: 'structured-data' as const }
  function directoryFixture() {
    let reply: 'complete' | 'incomplete' = 'incomplete'
    const f = fixture(vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: reply === 'complete' ? '[{"chapterNumber":1}]' : raw })
      return { finishReason: reply === 'complete' ? 'stop' : 'length', usage: null }
    }))
    const failed = async (from: number, to: number, nonce: string) => {
      reply = 'incomplete'
      const run = f.owner.begin(selection(f, from, to, nonce))
      await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: directoryTask })
      return run.handle
    }
    const finished = async (from: number, to: number, nonce: string) => {
      reply = 'complete'
      const run = f.owner.begin(selection(f, from, to, nonce)), range = { startChapter: from, endChapter: to }
      await f.owner.execute({ handle: run.handle, invocationNonce: nonce, task: directoryTask })
      f.db.transaction(() => {
        const receipt = BlueprintRepository.commitRange({ mode: 'replace-range', operationId: `commit-${nonce}`, startChapter: from, endChapter: to, blueprints: rows(from, to) },
          () => f.owner.assertSourcesCurrent(run.handle, range))
        f.owner.recordDirectoryCommit(run.handle, range, receipt)
      }).immediate()
      return run.handle
    }
    const listed = () => f.owner.listRecovery().planning.map(item => item.handle.runId)
    const startedMinuteEarlier = (handle: { runId: string }) =>
      f.db.prepare('UPDATE generation_runs SET created_at_ms=created_at_ms-60000 WHERE run_id=?').run(handle.runId)
    return { ...f, failed, finished, listed, startedMinuteEarlier }
  }

  it('生成完的一批蓝图，作者改了其中一章或角色名单变了以后，运行侧页与蓝图页都不再给它', async () => {
    const f = directoryFixture()
    await f.finished(1, 3, 'first-batch')
    await f.finished(4, 6, 'second-batch')
    expect(f.listed()).toEqual([])
    BlueprintRepository.upsert({ ...rows(2, 2)[0], keyEvents: '作者改过第 2 章' })
    expect(f.listed()).toEqual([])
    expect(f.owner.findBlueprintRecovery()).toBeNull()
    f.db.prepare("UPDATE project_core SET characters_arch='采纳新角色后的名单' WHERE id='main'").run()
    expect(f.listed()).toEqual([])
    expect(f.owner.findBlueprintRecovery()).toBeNull()
  })

  it('缺的章节后来由另一次生成补齐：旧恢复稿不再列出，候选原文照样读得到', async () => {
    const f = directoryFixture()
    const interrupted = await f.failed(1, 3, 'interrupted')
    expect(f.listed()).toEqual([interrupted.runId])
    f.startedMinuteEarlier(interrupted)
    await f.finished(1, 3, 'filled-later')
    expect(f.listed()).toEqual([])
    expect(f.owner.findBlueprintRecovery()).toBeNull()
    expect(f.owner.readContext(interrupted).blueprintRecovery?.draft).toBe(raw)
  })

  it('缺的章节由另一次生成补齐后，其中一章定稿写入章节要点：旧恢复稿仍不列出', async () => {
    const f = directoryFixture()
    const interrupted = await f.failed(1, 3, 'interrupted')
    f.startedMinuteEarlier(interrupted)
    await f.finished(1, 3, 'filled-later')
    expect(f.listed()).toEqual([])
    expect(BlueprintRepository.updateNotes(2, '定稿后写入的章节要点')).toBe(true)
    expect(f.listed()).toEqual([])
    expect(f.owner.findBlueprintRecovery()).toBeNull()
  })

  it('补齐之后改蓝图行的任一列：恢复稿重新列出，当且仅当这一列算进冻结的规划内容', async () => {
    const f = directoryFixture()
    const interrupted = await f.failed(1, 3, 'interrupted')
    f.startedMinuteEarlier(interrupted)
    await f.finished(1, 3, 'filled-later')
    const columns = (f.db.prepare('PRAGMA table_info(blueprints)').all() as Array<{ name: string }>)
      .map(column => column.name).filter(name => name !== 'chapter_number')
    const relisted: Record<string, boolean> = {}, planningChanged: Record<string, boolean> = {}
    for (const column of columns) {
      const before = f.db.prepare(`SELECT ${column} AS value FROM blueprints WHERE chapter_number=2`).get() as { value: unknown }
      const hashBefore = planningBlueprintSourceHash(f.db, 2)
      f.db.prepare(`UPDATE blueprints SET ${column}=? WHERE chapter_number=2`).run(column === 'characters' ? '["后来加入的角色"]' : `改过的${column}`)
      planningChanged[column] = planningBlueprintSourceHash(f.db, 2) !== hashBefore
      relisted[column] = f.listed().includes(interrupted.runId)
      f.db.prepare(`UPDATE blueprints SET ${column}=? WHERE chapter_number=2`).run(before.value)
    }
    expect(relisted).toEqual(planningChanged)
    expect(relisted).toMatchObject({ title: true, key_events: true, notes: false, notes_updated_at: false })
  })

  it('缺的章节作者只新建了空白蓝图（没填内容就保存）：恢复稿照常列出', async () => {
    const f = directoryFixture()
    const interrupted = await f.failed(1, 3, 'interrupted')
    for (const chapterNumber of [1, 2]) BlueprintRepository.upsert({ chapterNumber, title: '', role: '发展', purpose: '', keyEvents: '', characters: [],
      suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '' })
    f.db.prepare('INSERT INTO blueprints (chapter_number, title, role, purpose, key_events, characters, suspense_hook, user_guidance) VALUES (3, \'\', NULL, NULL, NULL, NULL, NULL, NULL)').run()
    expect(f.listed()).toEqual([interrupted.runId])
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(interrupted)
    expect(f.owner.readContext(interrupted).planningDraft?.standing).toBe('open')
  })

  it('缺的章节作者手写补齐（没有走生成提交）：恢复稿照常列出', async () => {
    const f = directoryFixture()
    const interrupted = await f.failed(1, 3, 'interrupted')
    f.startedMinuteEarlier(interrupted)
    for (const row of rows(1, 3, '作者手写补齐')) BlueprintRepository.upsert(row)
    expect(f.listed()).toEqual([interrupted.runId])
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(interrupted)
  })

  it.each([
    ['user_guidance', { userGuidance: '这几章改成雨夜' }],
    ['role', { role: '高潮' }],
  ])('重新生成已有章节没成功，作者只改了 %s：恢复稿照常列出', async (_field, change) => {
    const f = directoryFixture()
    for (const row of rows(1, 3, '作者早先写好的')) BlueprintRepository.upsert(row)
    const regenerate = await f.failed(1, 3, 'regenerate')
    f.startedMinuteEarlier(regenerate)
    for (const row of rows(1, 3, '作者早先写好的')) BlueprintRepository.upsert({ ...row, ...change })
    expect(f.listed()).toEqual([regenerate.runId])
    expect(f.owner.readContext(regenerate).planningDraft?.standing).toBe('open')
  })

  it('开跑之后的正式提交覆盖了这几章，但其中一章后来被删了：恢复稿照常列出', async () => {
    const f = directoryFixture()
    for (const row of rows(1, 3, '作者早先写好的')) BlueprintRepository.upsert(row)
    const regenerate = await f.failed(1, 3, 'regenerate')
    f.startedMinuteEarlier(regenerate)
    BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'later', startChapter: 1, endChapter: 3, blueprints: rows(1, 3, '后来生成的') })
    expect(f.listed()).toEqual([])
    BlueprintRepository.delete(2)
    expect(f.listed()).toEqual([regenerate.runId])
  })

  it('正式提交之后删掉其中一章，又重建成空白蓝图：恢复稿照常列出', async () => {
    const f = directoryFixture()
    for (const row of rows(1, 3, '作者早先写好的')) BlueprintRepository.upsert(row)
    const regenerate = await f.failed(1, 3, 'regenerate')
    f.startedMinuteEarlier(regenerate)
    BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'later', startChapter: 1, endChapter: 3, blueprints: rows(1, 3, '后来生成的') })
    expect(f.listed()).toEqual([])
    BlueprintRepository.delete(2)
    BlueprintRepository.upsert({ chapterNumber: 2, title: '', role: '发展', purpose: '', keyEvents: '', characters: [],
      suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '' })
    expect(f.listed()).toEqual([regenerate.runId])
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(regenerate)
  })

  it('正式提交之后作者手改了其中一章：恢复稿照常列出', async () => {
    const f = directoryFixture()
    const interrupted = await f.failed(1, 3, 'interrupted')
    f.startedMinuteEarlier(interrupted)
    BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'later', startChapter: 1, endChapter: 3, blueprints: rows(1, 3, '后来生成的') })
    expect(f.listed()).toEqual([])
    BlueprintRepository.upsert(rows(2, 2, '作者提交之后改过')[0])
    expect(f.listed()).toEqual([interrupted.runId])
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(interrupted)
  })

  it('早期版本一次开跑 1000 章的蓝图恢复稿，后来由正式提交补齐：打开恢复列表不卡住，作者改过最后一章后照常列出', async () => {
    const f = directoryFixture(), count = 1000
    f.db.prepare('UPDATE project_core SET total_chapters=?').run(count)
    const selected = selection(f, 1, count, 'legacy-large')
    selected.authorInputs = selected.authorInputs!.map(input => input.id === 'directory:author-config' ? { ...input, text: JSON.stringify({ totalChapters: count }) } : input)
    const interrupted = (await frozenAggregateRun(f, selected)).handle
    await f.owner.execute({ handle: interrupted, invocationNonce: 'legacy-large', task: directoryTask })
    f.startedMinuteEarlier(interrupted)
    BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'later', startChapter: 1, endChapter: count, blueprints: rows(1, count, '后来生成的关键事件。'.repeat(150)) })
    const listedWithin = (limitMs: number) => {
      const start = performance.now(), listed = f.listed()
      expect(performance.now() - start).toBeLessThan(limitMs)
      return listed
    }
    expect(listedWithin(5000)).toEqual([])
    BlueprintRepository.upsert(rows(count, count, '作者提交之后改了最后一章')[0])
    expect(listedWithin(5000)).toEqual([interrupted.runId])
  }, 120_000)

  it.each([
    ['读不出', 'not json'],
    ['缺这几章', '[]'],
  ])('晚于运行的提交记录%s：恢复稿照常列出，其余运行不受影响', async (_case, stored) => {
    const f = directoryFixture()
    const interrupted = await f.failed(1, 3, 'interrupted')
    f.startedMinuteEarlier(interrupted)
    BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'later', startChapter: 1, endChapter: 3, blueprints: rows(1, 3, '后来生成的') })
    const other = await f.failed(4, 6, 'other')
    expect(f.listed()).toEqual([other.runId])
    f.db.prepare("UPDATE blueprint_commit_operations SET character_sync_input=? WHERE operation_id='later'").run(stored)
    const list = f.owner.listRecovery()
    expect(list.planning.map(item => item.handle.runId).sort()).toEqual([interrupted.runId, other.runId].sort())
    expect(list.partial).toBeFalsy()
  })

  it('导入作者原稿只记了提交、保留原有蓝图（fill-empty）：恢复稿照常列出', async () => {
    const f = directoryFixture()
    for (const row of rows(1, 3, '作者早先写好的')) BlueprintRepository.upsert(row)
    const regenerate = await f.failed(1, 3, 'regenerate')
    f.startedMinuteEarlier(regenerate)
    BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'import', startChapter: 1, endChapter: 3, blueprints: rows(1, 3, '导入反推的') },
      undefined, undefined, 'fill-empty')
    expect(f.listed()).toEqual([regenerate.runId])
  })

  it('覆盖这几章的正式提交早于这次运行：作者之后再改也照常列出', async () => {
    const f = directoryFixture()
    await f.finished(1, 3, 'earlier-batch')
    f.db.prepare("UPDATE blueprint_commit_operations SET committed_at=datetime('now','-1 minute')").run()
    const regenerate = await f.failed(1, 3, 'regenerate')
    for (const row of rows(1, 3, '作者后来改过')) BlueprintRepository.upsert(row)
    expect(f.listed()).toEqual([regenerate.runId])
  })

  it('正式提交与这次运行开跑在同一秒，分不清先后：恢复稿照常列出', async () => {
    const f = directoryFixture()
    const interrupted = await f.failed(1, 3, 'interrupted')
    await f.finished(1, 3, 'same-second')
    f.db.prepare("UPDATE generation_runs SET created_at_ms=(SELECT CAST(strftime('%s',committed_at) AS INTEGER)*1000+500 FROM blueprint_commit_operations WHERE operation_id='commit-same-second') WHERE run_id=?")
      .run(interrupted.runId)
    expect(f.listed()).toEqual([interrupted.runId])
  })

  it('只补齐了缺的一部分章节，或重新生成已有章节没成功：恢复稿照常列出', async () => {
    const f = directoryFixture()
    BlueprintRepository.upsert(rows(2, 2, '作者早先写好的第 2 章')[0])
    const regenerate = await f.failed(1, 3, 'regenerate')
    BlueprintRepository.upsert(rows(3, 3, '作者后来只补了第 3 章')[0])
    expect(f.listed()).toEqual([regenerate.runId])
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(regenerate)
  })

  it('缺的章节都补上了，但重新生成没成功的那章仍是作者原来的内容：恢复稿照常列出', async () => {
    const f = directoryFixture()
    BlueprintRepository.upsert(rows(2, 2, '作者早先写好的第 2 章')[0])
    const regenerate = await f.failed(1, 3, 'regenerate')
    BlueprintRepository.upsert(rows(1, 1, '作者后来补的第 1 章')[0])
    BlueprintRepository.upsert(rows(3, 3, '作者后来补的第 3 章')[0])
    expect(f.listed()).toEqual([regenerate.runId])
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(regenerate)
  })

  it('每份恢复稿带上生成时的章节范围与生成时间', async () => {
    const f = directoryFixture()
    const before = Date.now()
    const handle = await f.failed(4, 6, 'append')
    const draft = f.owner.readContext(handle).planningDraft
    expect(draft).toMatchObject({ requestedRange: { from: 4, to: 6 }, standing: 'open' })
    expect(draft!.createdAtMs).toBeGreaterThanOrEqual(before - 1000)
    expect(draft!.createdAtMs).toBeLessThanOrEqual(Date.now())
  })

  it('作者放弃一份恢复稿：运行侧页与蓝图页都不再给它，候选原文与运行记录不变', async () => {
    const f = directoryFixture()
    const older = await f.failed(1, 3, 'older')
    const newer = await f.failed(1, 3, 'newer')
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(newer)
    const repository = new GenerationRunRepository(() => f.db), frozen = repository.get(newer.runId)
    const attempts = f.db.prepare('SELECT * FROM generation_attempts').all(), artifacts = f.db.prepare('SELECT * FROM generation_artifacts').all()
    f.owner.setRecoveryAbandoned({ handle: newer, abandoned: true })
    f.owner.setRecoveryAbandoned({ handle: newer, abandoned: true })
    expect(f.listed()).toEqual([older.runId])
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(older)
    expect(f.owner.readContext(newer)).toMatchObject({ planningDraft: { standing: 'dismissed' }, blueprintRecovery: { draft: raw } })
    expect(repository.get(newer.runId)).toEqual(frozen)
    expect(f.db.prepare('SELECT * FROM generation_attempts').all()).toEqual(attempts)
    expect(f.db.prepare('SELECT * FROM generation_artifacts').all()).toEqual(artifacts)
    expect(f.reopen().listRecovery().planning.map(item => item.handle.runId)).toEqual([older.runId])
  })

  it('生成正在进行的那份：章节被别处补齐也不判为过时，也不能放弃', async () => {
    let release: (() => void) | undefined
    const f = fixture(vi.fn<GenerationRunServiceDependencies['dispatch']>(async () => {
      await new Promise<void>(resolve => { release = resolve }); return { finishReason: null, usage: null }
    }))
    const run = f.owner.begin(selection(f, 1, 3, 'running'))
    const work = f.owner.execute({ handle: run.handle, invocationNonce: 'running', task: directoryTask })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    f.db.prepare('UPDATE generation_runs SET created_at_ms=created_at_ms-60000 WHERE run_id=?').run(run.handle.runId)
    BlueprintRepository.commitRange({ mode: 'replace-range', operationId: 'elsewhere', startChapter: 1, endChapter: 3, blueprints: rows(1, 3, '别处生成的蓝图') })
    expect(f.owner.readContext(run.handle).planningDraft?.standing).toBe('open')
    expect(() => f.owner.setRecoveryAbandoned({ handle: run.handle, abandoned: true })).toThrow('GENERATION_PLANNING_RECOVERY_IN_FLIGHT')
    release!(); await work
    expect(f.owner.readContext(run.handle).planningDraft?.standing).toBe('superseded')
  })

  it('一条运行读不出时只跳过它，其余恢复稿照常判定', async () => {
    const f = directoryFixture()
    const open = await f.failed(4, 6, 'still-open')
    await f.finished(1, 3, 'done')
    BlueprintRepository.upsert({ ...rows(2, 2)[0], keyEvents: '作者改过第 2 章' })
    const broken = await f.failed(4, 6, 'broken')
    f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.sourceManifest.policy.version','unknown-policy') WHERE run_id=?").run(broken.runId)
    const list = f.owner.listRecovery()
    expect(list.planning.map(item => item.handle.runId)).toEqual([open.runId])
    expect(list.partial).toBe(true)
    expect(f.owner.findBlueprintRecovery()?.handle).toEqual(open)
    expect(f.listed()).toEqual([open.runId])
  })

  it('大纲一批写进正式大纲后，作者又改了这批里的章：不再列为可恢复', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: outlineEntry(Number((request as { task: GenerationTask }).task.purpose.split(':')[2])) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    f.db.prepare('UPDATE project_core SET total_chapters=?').run(2)
    const run = f.owner.begin(outlineSelection(f, 2))
    for (const chapter of [1, 2]) {
      await f.owner.execute({ handle: run.handle, invocationNonce: `outline-${chapter}`, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
      acceptOutline(f.owner, run.handle)
    }
    const progress = f.owner.readContext(run.handle).plotOutline!
    const synopsis = renderPlotOutlineRange(progress.composition!.text, progress.range, progress.sourceExpected)
    f.db.transaction(() => {
      if (f.owner.assertSynopsisCommit(run.handle, synopsis, progress.sourceExpected)
        || ProjectCoreRepository.commitSynopsis({ synopsis, expected: progress.sourceExpected, generationRunHandle: run.handle }, f.db)) f.owner.recordPlotOutlineCommit(run.handle)
    }).immediate()
    expect(f.owner.listRecovery().planning).toEqual([])
    f.db.prepare('UPDATE project_core SET synopsis=?').run(synopsis.replace('林岚确认第1份证词', '作者改写了第 1 章'))
    expect(f.owner.listRecovery().planning).toEqual([])
    expect(f.owner.readContext(run.handle).planningDraft).toMatchObject({ requestedRange: { from: 1, to: 2 }, standing: 'superseded' })
  })

  it('大纲一批中断后，作者给缺的章加了空标题，或手写补齐了这一章：都照常列出', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: outlineEntry(Number((request as { task: GenerationTask }).task.purpose.split(':')[2])) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    f.db.prepare('UPDATE project_core SET total_chapters=?').run(2)
    const run = f.owner.begin(outlineSelection(f, 2))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'outline-1', task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    acceptOutline(f.owner, run.handle)
    expect(f.owner.listRecovery().planning.map(item => item.handle.runId)).toEqual([run.handle.runId])
    f.db.prepare('UPDATE project_core SET synopsis=?').run(`${outlineEntry(1)}\n\n## 第2章：待定\n`)
    expect(f.owner.listRecovery().planning.map(item => item.handle.runId)).toEqual([run.handle.runId])
    f.db.prepare('UPDATE project_core SET synopsis=?').run(`${outlineEntry(1)}\n\n## 第2章：待定\n作者自己写了第 2 章的行动与结果。`)
    expect(f.owner.listRecovery().planning.map(item => item.handle.runId)).toEqual([run.handle.runId])
    expect(f.owner.readContext(run.handle).planningDraft?.standing).toBe('open')
  })

  it('重新生成已有的一章大纲，写完了但没存进正式大纲，作者只改了这一章的标题：照常列出', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: outlineEntry(1) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    const original = renderPlotOutlineSynopsis('## 第1章：旧的一夜\n林岚第一次到旧港。', 1, { totalChapters: 1, writingLanguage: 'zh-CN' })
    f.db.prepare('UPDATE project_core SET total_chapters=?, synopsis=?').run(1, original)
    const run = f.owner.begin(outlineSelection(f, 1))
    await f.owner.execute({ handle: run.handle, invocationNonce: 'outline-1', task: outlineTask(f.owner.read(run.handle).plotOutline!) })
    acceptOutline(f.owner, run.handle)
    expect(f.owner.readContext(run.handle).plotOutline!.cursor).toEqual({ kind: 'complete' })
    f.db.prepare('UPDATE project_core SET synopsis=?').run(original.replace('旧的一夜', '旧港初夜'))
    expect(f.owner.listRecovery().planning.map(item => item.handle.runId)).toEqual([run.handle.runId])
    expect(f.owner.readContext(run.handle).planningDraft?.standing).toBe('open')
  })

  it('升级前正式写入、运行上没有这一笔的大纲：这一批原样还在正式大纲里就不列出，作者改过其中一章后照常列出', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: outlineEntry(Number((request as { task: GenerationTask }).task.purpose.split(':')[2])) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    f.db.prepare('UPDATE project_core SET total_chapters=?').run(2)
    const run = f.owner.begin(outlineSelection(f, 2))
    for (const chapter of [1, 2]) {
      await f.owner.execute({ handle: run.handle, invocationNonce: `outline-${chapter}`, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
      acceptOutline(f.owner, run.handle)
    }
    const progress = f.owner.readContext(run.handle).plotOutline!
    const synopsis = renderPlotOutlineRange(progress.composition!.text, progress.range, progress.sourceExpected)
    f.db.transaction(() => f.owner.assertSynopsisCommit(run.handle, synopsis, progress.sourceExpected)
      || ProjectCoreRepository.commitSynopsis({ synopsis, expected: progress.sourceExpected, generationRunHandle: run.handle }, f.db)).immediate()
    f.db.exec("UPDATE project_core SET premise='作者已修改前提' WHERE id='main'")
    expect(f.owner.listRecovery().planning).toEqual([])
    f.db.prepare('UPDATE project_core SET synopsis=?').run(synopsis.replace('林岚确认第1份证词', '作者改写了第 1 章'))
    expect(f.owner.listRecovery().planning.map(item => item.handle.runId)).toEqual([run.handle.runId])
  })

  it('作者放弃的蓝图恢复稿，重开项目后在来源没变时接着生成：运行侧页与蓝图页仍不给它', async () => {
    const f = directoryFixture()
    const kept = await f.failed(1, 3, 'kept')
    const dismissed = await f.failed(1, 3, 'dismissed')
    f.owner.setRecoveryAbandoned({ handle: dismissed, abandoned: true })
    const owner = f.reopen()
    expect(owner.listRecovery().planning.map(item => item.handle.runId)).toEqual([kept.runId])
    await owner.resume(dismissed)
    expect(owner.listRecovery().planning.map(item => item.handle.runId)).toEqual([kept.runId])
    expect(owner.findBlueprintRecovery()?.handle.runId).toBe(kept.runId)
    expect(owner.readContext({ ...dismissed, epoch: 'epoch-2' }).planningDraft?.standing).toBe('dismissed')
  })

  it('大纲一批正式写入后作者把正式大纲改回原样，再接着生成：仍不列为可恢复', async () => {
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (request, options) => {
      options.onVisible({ kind: 'delta', text: outlineEntry(Number((request as { task: GenerationTask }).task.purpose.split(':')[2])) })
      return { finishReason: 'stop', usage: null }
    })
    const f = fixture(dispatch)
    f.db.prepare('UPDATE project_core SET total_chapters=?').run(2)
    const original = f.db.prepare("SELECT synopsis FROM project_core WHERE id='main'").pluck().get()
    const run = f.owner.begin(outlineSelection(f, 2))
    for (const chapter of [1, 2]) {
      await f.owner.execute({ handle: run.handle, invocationNonce: `outline-${chapter}`, task: outlineTask(f.owner.read(run.handle).plotOutline!) })
      acceptOutline(f.owner, run.handle)
    }
    const progress = f.owner.readContext(run.handle).plotOutline!
    const synopsis = renderPlotOutlineRange(progress.composition!.text, progress.range, progress.sourceExpected)
    f.db.transaction(() => {
      if (f.owner.assertSynopsisCommit(run.handle, synopsis, progress.sourceExpected)
        || ProjectCoreRepository.commitSynopsis({ synopsis, expected: progress.sourceExpected, generationRunHandle: run.handle }, f.db)) f.owner.recordPlotOutlineCommit(run.handle)
    }).immediate()
    f.db.prepare("UPDATE project_core SET synopsis=? WHERE id='main'").run(original)
    const owner = f.reopen()
    expect(owner.listRecovery().planning).toEqual([])
    await owner.resume(run.handle)
    expect(owner.listRecovery().planning).toEqual([])
    expect(owner.readContext({ ...run.handle, epoch: 'epoch-2' }).planningDraft?.standing).toBe('superseded')
  })
})

describe('超长报错里学到真实窗口', () => {
  const snapshot: GenerationKnowledgeSnapshot = { version: 1, state: 'empty', storageState: 'absent', query: '第一章', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] }
  const prepareRequest = { chapterNumber: 1, promptKeys: ['first_chapter_draft'], skillStages: [], authorInputs: [], query: '第一章', selectedDraftIds: [] }
  const outlinePrompt = '短细纲输入', base = '首稿输入', outlineText = '前驱：信已送到；行动：读信。'
  const budgetOf = (contextWindowTokens: number, contextWindowSource: 'default' | 'manual' = 'default') =>
    ({ inputTokens: Math.max(0, contextWindowTokens - 2048 - 512), contextWindowTokens, contextWindowSource, reservedOutputTokens: 2048, safetyMarginTokens: 512 })
  const decisionOf = (budget: ReturnType<typeof budgetOf>) => ({ version: 1 as const, verdict: 'admitted' as const,
    promptHash: textHash(base), shortOutlinePromptHash: textHash(outlinePrompt), budget,
    capacity: { maxInputUnits: 8000, methodVersion: 'utf8-bytes-v1' as const, admittedUnits: 1 },
    coverage: { required: 1, included: 1, complete: true }, omitted: [],
    included: [{ sourceId: 'author:required', revision: 1, contentHash: 'a'.repeat(64), category: 'author' as const, required: true, units: 1 }] })
  const outlineCall = { purpose: DRAFT_SHORT_OUTLINE_PURPOSE, output: 'visible-text' as const, messages: [{ role: 'user' as const, content: outlinePrompt }] }
  const reject = (body: unknown) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 400 })))
  const prepareRetry = (f: ReturnType<typeof fixture>, handle: MainGenerationRunHandle) =>
    f.owner.prepareDraftContext({ ...prepareRequest, modelId: f.model.id, contextWindowRetryOf: handle }, snapshot)

  it('比这次用的窗口小：回执标记可重试，重试的额度按学到的窗口收紧', async () => {
    reject(contextLengthSamples.siliconflow)
    const f = fixture()
    f.model.capabilities = { ...f.model.capabilities!, contextWindowTokens: 1_048_576 }
    const run = f.owner.begin({ ...f.begin, materialDecision: decisionOf(budgetOf(1_048_576)) })
    const rejected = await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineCall })
    expect(rejected.outcome.receipt).toMatchObject({ failureCode: 'GENERATION_CONTEXT_LENGTH_EXCEEDED', retryWithLearnedWindow: true })
    expect(JSON.stringify(rejected)).not.toContain('max_seq_len')
    expect(prepareRetry(f, run.handle).materialBudget).toEqual({ inputTokens: 32_768 - 2048 - 512, contextWindowTokens: 32_768, contextWindowSource: 'learned', reservedOutputTokens: 2048, safetyMarginTokens: 512 })
  })

  it('手填窗口不被覆盖，这次运行仍按学到的值重试；模型档案不变，同模型的在途运行不受影响', async () => {
    const f = fixture()
    f.model.capabilities = { ...f.model.capabilities!, contextWindowTokens: 1_048_576 }
    const before = structuredClone(f.model)
    const other = f.owner.begin({ ...f.begin, uiActionNonce: 'other', materialDecision: decisionOf(budgetOf(1_048_576, 'manual')) })
    const run = f.owner.begin({ ...f.begin, materialDecision: decisionOf(budgetOf(1_048_576, 'manual')) })
    reject(contextLengthSamples.siliconflow)
    await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineCall })
    expect(prepareRetry(f, run.handle).materialBudget.contextWindowTokens).toBe(32_768)
    expect(f.model).toEqual(before)
    expect(f.owner.prepareDraftContext({ ...prepareRequest, modelId: f.model.id }, snapshot).materialBudget.contextWindowTokens).toBe(1_048_576)
    syntheticStream()
    expect((await f.owner.execute({ handle: other.handle, invocationNonce: 'outline', task: outlineCall })).outcome.receipt.failureCode).toBeUndefined()
  })

  it.each([
    ['读不出窗口', { error: { message: 'The input token count (1200000) exceeds the maximum number of tokens' } }, budgetOf(1_048_576)],
    ['报的窗口不比这次小', contextLengthSamples.siliconflow, budgetOf(32_768)],
    ['可选材料早已放不下，缩窗口也没有变化', contextLengthSamples.siliconflowMaxTokens, budgetOf(2_000)],
  ])('%s：不标记重试', async (_name, body, budget) => {
    reject(body)
    const f = fixture(), run = f.owner.begin({ ...f.begin, materialDecision: decisionOf(budget) })
    const rejected = await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineCall })
    expect(rejected.outcome.receipt.failureCode).toBe('GENERATION_CONTEXT_LENGTH_EXCEEDED')
    expect(rejected.outcome.receipt.retryWithLearnedWindow).toBeUndefined()
  })

  describe('学到的窗口下一次直接用（ADR-0028）', () => {
    const guessed = (f: ReturnType<typeof fixture>) => Object.assign(f.model, { provider: 'custom', baseUrl: 'https://compatible.example/v1', modelName: 'future',
      maxTokens: 65_536, capabilities: { contextWindowTokens: null, maxOutputTokens: 65_536, reasoning: false, structuredOutput: false, usage: false } })
    const sentMaxTokens = (fetch: ReturnType<typeof syntheticStream>) => JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).max_tokens
    const firstRequest = { ...task, purpose: 'chapter-draft' }
    const learnFromRejection = async (f: ReturnType<typeof fixture>) => {
      reject(contextLengthSamples.siliconflowMaxTokens)
      const failed = f.owner.begin({ ...f.begin, uiActionNonce: 'learn' })
      const rejected = await f.owner.execute({ handle: failed.handle, invocationNonce: 'learn', task: firstRequest })
      expect(rejected.outcome.receipt.failureCode).toBe('GENERATION_CONTEXT_LENGTH_EXCEEDED')
    }

    it('服务商报过一次超长：下一次写稿的额度和 max_tokens 都按学到的窗口，请求不再撞超长', async () => {
      const f = fixture()
      guessed(f)
      await learnFromRejection(f)
      expect(resolveContextWindow(f.model)).toEqual({ tokens: 32_768, source: 'learned' })
      expect(f.owner.prepareDraftContext({ ...prepareRequest, modelId: f.model.id }, snapshot).materialBudget).toMatchObject({ contextWindowTokens: 32_768, contextWindowSource: 'learned', reservedOutputTokens: 16_384 })
      const fetch = syntheticStream()
      const next = f.owner.begin({ ...f.begin, uiActionNonce: 'next' })
      expect((await f.owner.execute({ handle: next.handle, invocationNonce: 'next', task: firstRequest })).outcome.receipt.failureCode).toBeUndefined()
      expect(sentMaxTokens(fetch)).toBe(16_384)
    })

    it('批量写稿的根预算已经冻结：之后的每章仍按学到的窗口发送', async () => {
      const f = fixture()
      guessed(f)
      const authorInputs = [{ id: 'draft:target-units', text: '20' }]
      const batch = f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 2 }, targetUnits: 20,
        uiActionNonce: 'batch', modelId: f.model.id, authorInputs, promptKeys: f.begin.promptKeys, skillStages: [] })
      await learnFromRejection(f)
      const fetch = syntheticStream()
      const chapter = f.owner.begin({ ...f.begin, uiActionNonce: 'chapter', authorInputs, batchId: batch.batchId, parentRootActionId: batch.rootHandle.rootActionId })
      await f.owner.execute({ handle: chapter.handle, invocationNonce: 'chapter', task: firstRequest })
      expect(sentMaxTokens(fetch)).toBe(16_384)
    })

    it('学到窗口不影响同模型的在途运行：它按开始时的值继续发送', async () => {
      const f = fixture()
      guessed(f)
      const other = f.owner.begin({ ...f.begin, uiActionNonce: 'other' })
      await learnFromRejection(f)
      const fetch = syntheticStream()
      expect((await f.owner.execute({ handle: other.handle, invocationNonce: 'other', task: firstRequest })).outcome.receipt.failureCode).toBeUndefined()
      expect(sentMaxTokens(fetch)).toBe(65_536)
    })

    it('学到窗口后重开作品，在途运行照常恢复', async () => {
      const f = fixture()
      guessed(f)
      const other = f.owner.begin({ ...f.begin, uiActionNonce: 'other' })
      await learnFromRejection(f)
      const owner = f.reopen()
      await expect(owner.resume(other.handle)).resolves.toBeDefined()
    })

    it('旧版本按旧规则冻结的收据：恢复不报模型变了，按收据值发送', async () => {
      const f = fixture()
      guessed(f)
      Object.assign(f.model, { capabilities: { contextWindowTokens: 40_000, maxOutputTokens: 65_536, reasoning: false, structuredOutput: false, usage: false }, capabilitySources: { contextWindowTokens: 'manual' } })
      const legacyRule = vi.spyOn(modelProfileDraft, 'resolveContextWindow').mockReturnValue({ tokens: 200_000, source: 'preset' })
      cleanups.push(() => legacyRule.mockRestore())
      const old = f.owner.begin({ ...f.begin, uiActionNonce: 'old' })
      legacyRule.mockRestore()
      const fetch = syntheticStream()
      await expect(f.owner.execute({ handle: old.handle, invocationNonce: 'old', task: firstRequest })).resolves.toBeDefined()
      expect(sentMaxTokens(fetch)).toBe(65_536)
      const owner = f.reopen()
      await expect(owner.resume(old.handle)).resolves.toBeDefined()
    })
  })

  it('重试开新运行后，短细纲已成功、正文超长的旧运行不进恢复列表', async () => {
    const fetch = syntheticStream()
    const f = fixture(dispatchOutlineThenReject()), run = f.owner.begin({ ...f.begin, materialDecision: decisionOf(budgetOf(1_048_576)) })
    await f.owner.execute({ handle: run.handle, invocationNonce: 'outline', task: outlineCall })
    const rejected = await f.owner.execute({ handle: run.handle, invocationNonce: 'prose',
      task: { ...task, messages: [{ role: 'user', content: `${base}\n\n${draftShortOutlineBlock('zh-CN', outlineText)}` }] } })
    expect(rejected.outcome.receipt.retryWithLearnedWindow).toBe(true)
    const next = f.owner.restart(run.handle, { ...f.begin, uiActionNonce: 'click:retry', materialDecision: decisionOf(budgetOf(16_384)) })
    expect(next.handle.runId).not.toBe(run.handle.runId)
    expect(f.owner.listRecovery().drafts.map(item => item.view.handle.runId)).not.toContain(run.handle.runId)
    expect(fetch).not.toHaveBeenCalled()
  })

  function dispatchOutlineThenReject(): GenerationRunServiceDependencies['dispatch'] {
    let calls = 0
    return async (_request, options) => {
      if (++calls > 1) throw new ProviderContextLengthError(16_384)
      options.onVisible({ kind: 'delta', text: outlineText })
      return { finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, reasoningTokens: null, accounting: 'included-in-completion', totalIncludesReasoning: true, trusted: true } }
    }
  }
})

describe('生成记录读不出时只影响读写它的操作（ADR-0030 进门封存）', () => {
  type Db = import('better-sqlite3').Database
  type Victim = { root: string; run: string; attempt: string }
  const set = (table: string, column: string, key: string, pick: keyof Victim, value: string | Buffer) =>
    (db: Db, v: Victim) => { db.prepare(`UPDATE ${table} SET ${column}=? WHERE ${key}=?`).run(value, v[pick]) }
  const damages: [string, (db: Db, v: Victim) => void][] = [
    ['action_json 语法坏', set('generation_roots', 'action_json', 'root_action_id', 'root', '{坏')],
    ['budget_json 语法坏', set('generation_roots', 'budget_json', 'root_action_id', 'root', '{坏')],
    ['action_json 写成 null', set('generation_roots', 'action_json', 'root_action_id', 'root', 'null')],
    ['binding_json 语法坏', set('generation_runs', 'binding_json', 'run_id', 'run', '{坏')],
    ['binding_json 写成 []', set('generation_runs', 'binding_json', 'run_id', 'run', '[]')],
    ['binding_json 存成 BLOB', set('generation_runs', 'binding_json', 'run_id', 'run', Buffer.from('{"projectId":"project"}'))],
    ['attempt_json 语法坏', set('generation_attempts', 'attempt_json', 'attempt_id', 'attempt', '{坏')],
    ['attempt_json 写成 null', set('generation_attempts', 'attempt_json', 'attempt_id', 'attempt', 'null')],
    ['usage_receipt_json 语法坏', set('generation_attempts', 'usage_receipt_json', 'attempt_id', 'attempt', '{坏')],
    ['usage_receipt_json 写成字符串', set('generation_attempts', 'usage_receipt_json', 'attempt_id', 'attempt', '"x"')],
    ['一棵树里三格同时坏', (db, v) => {
      set('generation_roots', 'action_json', 'root_action_id', 'root', '{坏')(db, v)
      set('generation_runs', 'binding_json', 'run_id', 'run', '{坏')(db, v)
      set('generation_attempts', 'usage_receipt_json', 'attempt_id', 'attempt', '{坏')(db, v) }],
    ['artifact_json 语法坏', set('generation_artifacts', 'artifact_json', 'attempt_id', 'attempt', '{坏')],
  ]
  const inFlight = (db: Db) => !!db.prepare("SELECT 1 FROM generation_attempts WHERE json_extract(attempt_json,'$.status') IN ('reserved','dispatch-marked') LIMIT 1").get()
  const byNonce = (db: Db, manifestKey: string) => db.prepare(`SELECT r.run_id FROM generation_runs r JOIN generation_roots g ON g.root_action_id=r.root_action_id
    WHERE json_extract(g.action_json,'$.projectId')=? AND json_extract(g.action_json,'$.uiActionNonce')=? AND json_extract(r.binding_json,'$.sourceManifest.${manifestKey}') IS NOT NULL`).all('project', 'none')
  const visibleDraft = (text: string): GenerationRunServiceDependencies['dispatch'] => async (_request, options) => {
    options.onVisible({ kind: 'delta', text }); return { finishReason: 'stop', usage: null } }

  function seed(dispatch: GenerationRunServiceDependencies['dispatch']) {
    const f = fixture(dispatch)
    const healthy = f.owner.begin(f.begin)
    const victim = f.owner.begin({ ...f.begin, uiActionNonce: 'victim' })
    const repository = new GenerationRunRepository(() => f.db)
    const stuck = repository.reserve(victim.handle.runId, 'stuck', textHash('stuck'), 200, 100)
    repository.markDispatched(stuck.attempt.attemptId)
    repository.snapshot(stuck.attempt.attemptId, 0, '坏根的正文')
    return { f, healthy, victim, v: { root: victim.handle.rootActionId, run: victim.handle.runId, attempt: stuck.attempt.attemptId } }
  }
  async function failingCalls(calls: [string, () => unknown][]): Promise<string[]> {
    const failures: string[] = []
    for (const [name, call] of calls) {
      try { await call() } catch (error) { failures.push(`${name}: ${(error as Error).message.slice(0, 120)}`) }
    }
    return failures
  }

  it.each(damages)('%s：崩溃重开后与它无关的入口全部可用，它自己那次生成不能继续', async (_name, damage) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const dispatch = vi.fn(visibleDraft('第一章正文。'))
    const { f, healthy, victim, v } = seed(dispatch)
    await f.owner.execute({ handle: healthy.handle, invocationNonce: 'healthy', task })
    damage(f.db, v)
    const directory: BeginGenerationRequest = { operation: 'chapter-blueprint-directory', uiActionNonce: 'blueprint-after', modelId: f.model.id,
      selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3],
      promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data', authorInputs: [
        { id: 'planning:target-units', text: '700' }, { id: 'directory:pacing-guidance', text: '先核实证据。' },
        { id: 'directory:author-config', text: '{"totalChapters":3}' },
        { id: 'directory:requested-range', text: JSON.stringify({ mode: 'full', startChapter: 1, endChapter: 3 }) }] }
    let owner: ReturnType<typeof fixture>['owner'] | undefined
    const repository = () => new GenerationRunRepository(() => f.db)

    const failures = await failingCalls([
      ['崩溃重开（建负责方）', () => { owner = f.reopen({ crashed: true }) }],
      ['第一次重开后坏根的尝试已不在进行中', () => { if (inFlight(f.db)) throw new Error('still in flight') }],
      ['list()', () => owner!.list(['chapter-draft', 'chapter-blueprint-directory'])],
      ['read(健康运行)', () => owner!.read(healthy.handle)],
      ['begin(新的正文生成)', () => owner!.begin({ ...f.begin, uiActionNonce: 'new-after' })],
      ['begin(章节蓝图目录)', () => owner!.begin(directory)],
      ['listRecovery()', () => owner!.listRecovery()],
      ['findBlueprintRecovery()', () => owner!.findBlueprintRecovery()],
      ['listBatches()', () => owner!.listBatches()],
      ['listDirectoryProgress()', () => owner!.listDirectoryProgress()],
      ['readLatestContinuityCheck()', () => owner!.readLatestContinuityCheck()],
      ['listContinuitySuggestions()', () => owner!.listContinuitySuggestions({ finalizationId: 'none' })],
      ['全书进行中查询', () => inFlight(f.db)],
      ['旧花名册开跑前的按点击号查询', () => byNonce(f.db, 'legacyRosterContext')],
      ['图谱开跑前的按点击号查询', () => byNonce(f.db, 'graphGenerationContext')],
      ['repository.readDirectoryProgress', () => repository().readDirectoryProgress('no-such-operation', false)],
      ['清空蓝图时退役恢复稿', () => f.db.transaction(() => repository().retireBlueprintRecoveryWithinTransaction())()],
      ['删章与重开用的未完批次扫描', () => new GenerationDraftEffects(f.db, repository()).unfinishedBatchChapters('project')],
      ['再崩溃重开一次', () => { owner = f.reopen({ crashed: true }) }],
      ['关书', () => owner!.suspendForProjectClose()],
    ])

    expect(failures).toEqual([])
    expect(inFlight(f.db)).toBe(false)
    expect(f.db.prepare('SELECT blocked_code FROM generation_roots WHERE root_action_id=?').pluck().get(v.root)).toBe('GENERATION_LEDGER_UNREADABLE')
    const reopened = f.reopen()
    expect(() => reopened.read(victim.handle)).toThrow('GENERATION_LEDGER_UNREADABLE')
    await expect(reopened.resume(victim.handle)).rejects.toThrow('GENERATION_LEDGER_UNREADABLE')
    expect(() => reopened.begin({ ...f.begin, uiActionNonce: 'victim' })).toThrow('GENERATION_LEDGER_UNREADABLE')
    expect(dispatch).toHaveBeenCalledTimes(1)
    f.db.pragma('wal_checkpoint(TRUNCATE)')
    const copy = path.join(f.root, 'export-copy.db')
    fs.copyFileSync(path.join(f.root, 'project.db'), copy)
    expect(() => sanitizePortableDatabase(copy)).not.toThrow()
  })

  it('根上原来已有别的阻断码：封存改成 GENERATION_LEDGER_UNREADABLE，原码记进封存记录，之后 block() 不再改它', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { f, victim, v } = seed(visibleDraft('第一章正文。'))
    f.db.prepare("UPDATE generation_roots SET blocked_code='ROOT_BUDGET_EXHAUSTED' WHERE root_action_id=?").run(v.root)
    set('generation_attempts', 'usage_receipt_json', 'attempt_id', 'attempt', '{坏')(f.db, v)
    const reopened = f.reopen({ crashed: true })
    const blocked = () => f.db.prepare('SELECT blocked_code FROM generation_roots WHERE root_action_id=?').pluck().get(v.root)
    expect(blocked()).toBe('GENERATION_LEDGER_UNREADABLE')
    const kept = JSON.parse(f.db.prepare(`SELECT json_extract(binding_json,'$."$ledgerUnreadable"') FROM generation_runs WHERE run_id=?`).pluck().get(v.run) as string)
    expect(kept).toContainEqual(expect.objectContaining({ table: 'generation_roots', recordId: v.root, column: 'blocked_code', previous: 'ROOT_BUDGET_EXHAUSTED' }))
    new GenerationRunRepository(() => f.db).block(v.root, 'ROOT_BUDGET_EXHAUSTED')
    expect(blocked()).toBe('GENERATION_LEDGER_UNREADABLE')
    expect(() => reopened.read(victim.handle)).toThrow('GENERATION_LEDGER_UNREADABLE')
  })

  it('封存时把树收尾：进行中的尝试落到终态、停表，再打开没有写入', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { f, v } = seed(visibleDraft('第一章正文。'))
    const repository = new GenerationRunRepository(() => f.db)
    const reserved = repository.reserve(v.run, 'reserved', textHash('reserved'), 200, 100)
    set('generation_roots', 'action_json', 'root_action_id', 'root', '{坏')(f.db, v)
    const since = Date.now() - 5_000
    f.db.prepare('UPDATE generation_roots SET active_elapsed_ms=1000,active_since_ms=? WHERE root_action_id=?').run(since, v.root)
    const db = new Database(path.join(f.root, 'project.db'))
    try {
      const sealStart = Date.now()
      admitGenerationLedger(db)
      const sealEnd = Date.now()
      const status = (id: string) => db.prepare("SELECT json_extract(attempt_json,'$.status') FROM generation_attempts WHERE attempt_id=?").pluck().get(id)
      expect([status(v.attempt), status(reserved.attempt.attemptId)]).toEqual(['unknown', 'cancelled-before-dispatch'])
      const clock = db.prepare('SELECT active_elapsed_ms AS elapsed,active_since_ms AS since FROM generation_roots WHERE root_action_id=?').get(v.root) as { elapsed: number; since: number | null }
      expect(clock.since).toBeNull()
      expect(clock.elapsed).toBeGreaterThanOrEqual(1000 + sealStart - since)
      expect(clock.elapsed).toBeLessThanOrEqual(1000 + sealEnd - since)
      const before = db.prepare('SELECT total_changes()').pluck().get()
      expect(admitGenerationLedger(db).sealedRootCount).toBe(0)
      expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(before)
    } finally { db.close() }
  })

  it('两批里一批的根读不出：批次列表照列好的那批，读坏的那批报封存码', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fixture()
    const options = { mode: 'draft_review' as const, range: { startChapter: 1, endChapter: 1 }, targetUnits: 20,
      modelId: f.model.id, authorInputs: [{ id: 'draft:target-units', text: '20' }], promptKeys: f.begin.promptKeys, skillStages: [] }
    const good = f.owner.beginBatch({ ...options, uiActionNonce: 'good-batch' })
    const bad = f.owner.beginBatch({ ...options, uiActionNonce: 'bad-batch' })
    f.owner.suspendForProjectClose()
    damageLedger(f.db, 'budget_json', bad.rootHandle)
    const reopened = f.reopen({ crashed: true })
    expect(reopened.listBatches().map(batch => batch.batchId)).toEqual([good.batchId])
    expect(reopened.readBatch(good.batchId).batchId).toBe(good.batchId)
    expect(() => reopened.readBatch(bad.batchId)).toThrow('GENERATION_LEDGER_UNREADABLE')
  })

  it.each([['章节蓝图目录', 'budget_json'], ['章节蓝图目录', 'action_json'], ['批次', 'budget_json'], ['批次', 'action_json']] as const)('%s的根 %s 读不出：其余入口照常', async (kind, column) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fixture()
    const directory: BeginGenerationRequest = { operation: 'chapter-blueprint-directory', uiActionNonce: 'victim-directory', modelId: f.model.id,
      selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3],
      promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data', authorInputs: [
        { id: 'planning:target-units', text: '700' }, { id: 'directory:pacing-guidance', text: '先核实证据。' },
        { id: 'directory:author-config', text: '{"totalChapters":3}' },
        { id: 'directory:requested-range', text: JSON.stringify({ mode: 'full', startChapter: 1, endChapter: 3 }) }] }
    const healthy = f.owner.begin(f.begin)
    const victim = kind === '章节蓝图目录' ? f.owner.begin(directory).handle
      : f.owner.beginBatch({ mode: 'draft_review', range: { startChapter: 1, endChapter: 1 }, targetUnits: 20, uiActionNonce: 'victim-batch',
        modelId: f.model.id, authorInputs: [{ id: 'draft:target-units', text: '20' }], promptKeys: f.begin.promptKeys, skillStages: [] }).rootHandle
    damageLedger(f.db, column, victim)
    const owner = f.reopen({ crashed: true })
    const repository = () => new GenerationRunRepository(() => f.db)
    expect(await failingLedgerCalls([
      ['list()', () => owner.list(['chapter-draft', 'chapter-blueprint-directory'])],
      ['read(健康运行)', () => owner.read(healthy.handle)],
      ['begin(新的正文生成)', () => owner.begin({ ...f.begin, uiActionNonce: 'new-after' })],
      ['begin(另一次蓝图目录)', () => owner.begin({ ...directory, uiActionNonce: 'directory-after' })],
      ['listRecovery()', () => owner.listRecovery()],
      ['findBlueprintRecovery()', () => owner.findBlueprintRecovery()],
      ['listBatches()', () => owner.listBatches()],
      ['listDirectoryProgress()', () => owner.listDirectoryProgress()],
      ['readLatestContinuityCheck()', () => owner.readLatestContinuityCheck()],
      ['repository.readDirectoryProgress', () => repository().readDirectoryProgress('no-such-operation', false)],
      ['清空蓝图时退役恢复稿', () => f.db.transaction(() => repository().retireBlueprintRecoveryWithinTransaction())()],
      ['删章与重开用的未完批次扫描', () => new GenerationDraftEffects(f.db, repository()).unfinishedBatchChapters('project')],
      ['关书', () => owner.suspendForProjectClose()],
    ])).toEqual([])
  })

  it.each(['[]', '["project","chapter-draft"]', '{"0":"project","1":"chapter-draft","2":"x"}'])('封存的根身份键 %s 认不出是哪次点击：按占用处理，新的生成被拒绝', async key => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fixture()
    const plain = f.owner.begin(f.begin)
    damageLedger(f.db, 'binding_json', plain.handle)
    f.db.prepare('UPDATE generation_roots SET idempotency_key=? WHERE root_action_id=?').run(key, plain.handle.rootActionId)
    const owner = f.reopen({ crashed: true })
    expect(() => owner.begin({ ...f.begin, uiActionNonce: '别的点击' })).toThrow('GENERATION_LEDGER_UNREADABLE')
  })

  it('封存的根身份键读不出：健康运行同一次点击的重放照常返回原运行，新的点击仍被拒绝', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fixture()
    const healthy = f.owner.begin({ ...f.begin, uiActionNonce: '健康的点击' })
    const plain = f.owner.begin(f.begin)
    damageLedger(f.db, 'binding_json', plain.handle)
    f.db.prepare("UPDATE generation_roots SET idempotency_key='[]' WHERE root_action_id=?").run(plain.handle.rootActionId)
    f.db.prepare(`UPDATE generation_runs SET open_key='["[]",null]' WHERE run_id=?`).run(plain.handle.runId)
    const owner = f.reopen({ crashed: true })
    const roots = rootCount(f.db)
    expect(owner.begin({ ...f.begin, uiActionNonce: '健康的点击' }).handle.runId).toBe(healthy.handle.runId)
    expect(() => owner.begin({ ...f.begin, uiActionNonce: '别的点击' })).toThrow('GENERATION_LEDGER_UNREADABLE')
    expect(rootCount(f.db)).toBe(roots)
  })

  it('同一点击号的蓝图目录兄弟运行被封存：健康运行的精确重放照常，精确命中封存运行与新运行仍报封存码', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fixture()
    const directory = (pacing: string): BeginGenerationRequest => ({ operation: 'chapter-blueprint-directory', uiActionNonce: '同一次点击', modelId: f.model.id,
      selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3],
      promptKeys: ['chapter_blueprint_chunk'], skillStages: ['planning'], output: 'structured-data', authorInputs: [
        { id: 'planning:target-units', text: '700' }, { id: 'directory:pacing-guidance', text: pacing },
        { id: 'directory:author-config', text: '{"totalChapters":3}' },
        { id: 'directory:requested-range', text: JSON.stringify({ mode: 'full', startChapter: 1, endChapter: 3 }) }] })
    const healthy = f.owner.begin(directory('先核实证据。'))
    const sibling = f.owner.begin(directory('换一种节奏。'))
    expect(sibling.handle.rootActionId).not.toBe(healthy.handle.rootActionId)
    damageLedger(f.db, 'binding_json', sibling.handle)
    const owner = f.reopen({ crashed: true })
    const roots = rootCount(f.db)

    expect(owner.begin(directory('先核实证据。')).handle.runId).toBe(healthy.handle.runId)
    expect(() => owner.begin(directory('换一种节奏。'))).toThrow('GENERATION_LEDGER_UNREADABLE')
    expect(() => owner.begin(directory('第三种。'))).toThrow('GENERATION_LEDGER_UNREADABLE')
    expect(rootCount(f.db)).toBe(roots)
  })

  it('点击号恰好以 import: 开头的普通运行被封存：不当作导入运行，导入槽位照常查找', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fixture()
    const plain = f.owner.begin({ ...f.begin, uiActionNonce: 'import:看起来像导入' })
    damageLedger(f.db, 'binding_json', plain.handle)
    f.reopen({ crashed: true })
    const imports = new ImportGeneration(f.db, new GenerationRunRepository(() => f.db), 'project')
    expect(imports.find({ runId: '别的导入', stage: 'global', batchId: 'done' })).toBeUndefined()
  })

  it.each([
    ['不弄坏（对照）', null],
    ['action_json 语法坏', set('generation_roots', 'action_json', 'root_action_id', 'root', '{坏')],
    ['带记账的 binding_json 语法坏', set('generation_runs', 'binding_json', 'run_id', 'run', '{坏')],
  ] as [string, ((db: Db, v: Victim) => void) | null][])('作者已保存的根（%s）：重开不报错，其余入口照常', async (_name, damage) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { f, healthy, v } = seed(visibleDraft('第一章正文。'))
    await f.owner.execute({ handle: healthy.handle, invocationNonce: 'healthy', task })
    f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.\"$runEffects\"',json('{\"plotOutlineAuthorEdit\":{}}')) WHERE run_id=?").run(v.run)
    damage?.(f.db, v)
    let owner: ReturnType<typeof fixture>['owner'] | undefined

    const failures = await failingCalls([
      ['崩溃重开（建负责方）', () => { owner = f.reopen({ crashed: true }) }],
      ['list()', () => owner!.list(['chapter-draft'])],
      ['listRecovery()', () => owner!.listRecovery()],
      ['begin(新的正文生成)', () => owner!.begin({ ...f.begin, uiActionNonce: 'new-after' })],
      ['关书', () => owner!.suspendForProjectClose()],
    ])

    expect(failures).toEqual([])
  })

  it('作者已保存的根，带记账的绑定读不出：封存后仍拒绝写入大纲与继续生成', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { f, victim, v } = seed(visibleDraft('第一章正文。'))
    f.db.prepare("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.\"$runEffects\"',json('{\"plotOutlineAuthorEdit\":{}}')) WHERE run_id=?").run(v.run)
    set('generation_runs', 'binding_json', 'run_id', 'run', '{坏')(f.db, v)
    const reopened = f.reopen({ crashed: true })

    expect(() => new GenerationRunRepository(() => f.db).assertPlotOutlineWritable(v.run)).toThrow('GENERATION_LEDGER_UNREADABLE')
    await expect(reopened.resume(victim.handle)).rejects.toThrow()
  })
})
