import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, expect, it, vi } from 'vitest'
import { initializeLegacyBaselineSchema } from '../../migrations/baseline-schema'
import { getDesktopMigrationRegistry, CURRENT_DESKTOP_SCHEMA_VERSION } from '../../migrations/desktop-registry'
import { SqliteSchemaAdapter } from '../../migrations/sqlite-schema-adapter'
import { migrateSchema } from '../../migrations/runner'
import { createMainGenerationOwner, safeGenerationModelReceipt } from '../main-generation-owner'
import { createModelExecutionLeaseReceipt, ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { MAIN_GENERATION_POLICY, readMainGenerationPolicy } from '../main-generation-plan'
import { GenerationRunRepository, textHash } from '../../repositories/generation-run-repository'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding, type GenerationSourceBindingInput } from '../generation-source-binding'
import { getProjectDb } from '../../database'
import { admitGenerationLedger } from '../../repositories/generation-ledger-admission'
import { generationOutputContract, type BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { GenerationRunServiceDependencies } from '../generation-run-service'
import { displayedErrorMessage } from '../../../src/i18n/app-errors'
import { shown } from '../../../src/i18n/__tests__/shown-locale'
import { DRAFT_VISIBLE_TEXT_VERSION } from '../../../src/shared/draft-visible-text'

vi.mock('../../database', () => ({ getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn(() => null) }))
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanup: (() => void)[] = []
afterEach(() => { for (const dispose of cleanup.splice(0)) dispose(); vi.restoreAllMocks() })
const prose = '林岚走进北塔，灯火照亮了石阶。'.repeat(20)
import type { AgentGenerationInput } from '../../../src/shared/agent-generation'
function fixture(dispatch?: GenerationRunServiceDependencies['dispatch']) {
  const base = path.resolve('.runtime/.cache/novel-quality-modernization/agent-owner-tests')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'owner-'))
  let db = new Database(path.join(root, 'project.db'))
  vi.mocked(getProjectDb).mockReturnValue(db)
  db.transaction(() => initializeLegacyBaselineSchema(db))()
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  db.exec("INSERT INTO project_core(id,project_name,words_per_chapter) VALUES('main','合成审稿',100); INSERT INTO blueprints(chapter_number,title) VALUES(1,'北塔');")
  db.prepare('INSERT INTO contents(id,body) VALUES(1,?)').run(prose)
  db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,280)")
  const model: ModelProfile = { id: 'synthetic', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1', apiKey: 'synthetic-key', baseUrl: 'https://api.openai.com/v1', temperature: 0.7, maxTokens: 2048, purposes: ['generation'], capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: true, usage: true } }
  const spy = vi.fn<GenerationRunServiceDependencies['dispatch']>(dispatch ?? (async () => ({ finishReason: 'stop', usage: null })))
  const deps = { db, projectStorageRoot: root, globalDataRoot: root, readBuiltinPrompt: () => JSON.stringify({key:'assistant_writing_identity',content:'冻结的合成提示词',systemRole:'写作助手'}) }
  const makeOwner = (epoch: string) => createMainGenerationOwner({ database: db, projectId: 'project', epoch, assertCurrent: () => {}, leases: new ModelExecutionLeaseRegistry({ loadModel: () => model }), loadModel: () => model, dispatch: spy,
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, { ...selection, projectId: 'project', epoch, modelReceipt, policy, outputContract: generationOutputContract(selection) }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(deps, previous, epoch, modelReceipt, readMainGenerationPolicy(previous.sourceManifest.policy)).binding })
  const owner = makeOwner('epoch-1')
  cleanup.push(() => { owner.suspendForProjectClose(); db.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const reopenStorage = () => { owner.suspendForProjectClose(); db.close(); db = new Database(path.join(root, 'project.db')); admitGenerationLedger(db); deps.db = db; vi.mocked(getProjectDb).mockReturnValue(db); const next=makeOwner('epoch-2'); cleanup.unshift(()=>next.suspendForProjectClose()); return next }
  const input: AgentGenerationInput = {mode:'planning',uiLocale:'zh-CN',historyMessages:[],userMessage:'帮我检查项目',tools:['read_project_state','start_workflow','propose_novel_config','propose_chapter_blueprint'].map(name=>({name,description:'合成工具',inputSchema:{type:'object'},requiresConfirmation:true,isReadOnly:false,source:'builtin'}))}
  const repository = new GenerationRunRepository(() => db)
  const modelReceipt = safeGenerationModelReceipt(createModelExecutionLeaseReceipt(model, { leaseId: 'old', createdAt: 0, expiresAt: 1 }))
  function openSaved(selection: BeginGenerationRequest & Pick<GenerationSourceBindingInput, 'agentInput' | 'agentSession' | 'agentWorkflowRegistrationId'>) {
    const binding = buildGenerationSourceBinding(deps, { ...selection, projectId: 'project', epoch: 'epoch-1',
      modelReceipt, policy: MAIN_GENERATION_POLICY, outputContract: generationOutputContract(selection) }).binding
    const run = repository.open({ ...binding, operation: selection.operation, uiActionNonce: selection.uiActionNonce,
      parentRootActionId: selection.parentRootActionId, frozenInputHash: textHash(JSON.stringify([binding.fingerprint, binding.contextSnapshotId, selection.output])),
      budget: MAIN_GENERATION_POLICY.budget })
    return { projectId: binding.projectId, epoch: binding.epoch, rootActionId: run.rootActionId, runId: run.runId }
  }
  function savedWorkflow(workflow: 'generate_draft' | 'generate_blueprint', roundCount = 1) {
    const key = textHash('saved-session')
    const registrationId = `agent-workflow:${textHash(workflow)}`
    const roundSelection = { operation: 'agent-round', modelId: model.id, promptKeys: ['assistant_writing_identity'],
      skillStages: [], selectedDraftIds: [], selectedFinalizedDraftIds: [], output: 'visible-text' } satisfies Omit<BeginGenerationRequest, 'uiActionNonce'>
    let rootActionId: string | undefined
    const rounds = Array.from({ length: roundCount }, (_, index) => {
      const handle = openSaved({ ...roundSelection, parentRootActionId: rootActionId, uiActionNonce: `agent:${key}:${index}`,
        agentInput: input, agentSession: { key, roundIndex: index } })
      rootActionId = handle.rootActionId
      const nonce = `round:${index}`
      const { attempt } = repository.reserve(handle.runId, nonce, textHash(nonce), 100, 50)
      repository.markDispatched(attempt.attemptId)
      const toolCalls = index === roundCount - 1 ? [{ name: 'start_workflow', arguments: { workflow } }] : []
      repository.settle(attempt.attemptId, { policy: { estimatorVersion: 'fixture', safetyMarginTokens: 0,
        reasoning: 'included-in-completion', canBoundTotalLiability: true }, trusted: true, actualTokens: 50,
        agentResponse: { version: 1, visibleText: '', toolCalls } }, 'stop')
      return { handle, attemptId: attempt.attemptId }
    })
    const last = rounds[rounds.length - 1]
    const child = openSaved({ operation: workflow === 'generate_draft' ? 'chapter-draft' : 'chapter-blueprint-directory',
      uiActionNonce: 'saved-child', modelId: model.id, chapterNumber: 1, promptKeys: workflow === 'generate_draft' ? ['first_chapter_draft'] : ['directory'],
      selectedDraftIds: [], selectedFinalizedDraftIds: [], skillStages: [], output: workflow === 'generate_draft' ? 'visible-text' : 'structured-data',
      authorInputs: workflow === 'generate_draft' ? [{ id: 'draft:target-units', text: '20' }] : [],
      parentRootActionId: last.handle.rootActionId, agentWorkflowRegistrationId: registrationId })
    const registration = { registrationId, workflow, parentHandle: last.handle, modelId: model.id, state: 'started', childHandles: [child] }
    db.prepare("UPDATE generation_attempts SET usage_receipt_json=json_set(usage_receipt_json,'$.agentActions',json(?)) WHERE attempt_id=?")
      .run(JSON.stringify({ [`agent-tool:${last.attemptId}:0`]: { status: 'completed', workflow: registration } }), last.attemptId)
    return { rounds, child }
  }
  return { get db() { return db }, owner, spy, repository, savedWorkflow, reopenStorage }
}

it('generic begin/execute不得冒充Agent轮次', async () => {
  const f = fixture()
  const { rounds: [{ handle }] } = f.savedWorkflow('generate_draft')
  expect(()=>f.owner.begin({operation:'agent-round',uiActionNonce:'绕过',modelId:'synthetic',promptKeys:['assistant_writing_identity'],skillStages:[],selectedDraftIds:[],selectedFinalizedDraftIds:[],output:'visible-text'})).toThrow('GENERATION_AGENT_ADMISSION_REQUIRED')
  await expect(f.owner.execute({handle,invocationNonce:'绕过',task:{purpose:'agent',output:'visible-text',messages:[{role:'user',content:'伪造'}]}})).rejects.toThrow('GENERATION_AGENT_ADMISSION_REQUIRED')
  expect(f.spy).not.toHaveBeenCalled()
  expect(() => f.owner.begin({ operation: 'chapter-draft', uiActionNonce: 'child', modelId: 'synthetic', chapterNumber: 1,
    parentRootActionId: handle.rootActionId, promptKeys: ['first_chapter_draft'], skillStages: [], selectedDraftIds: [], selectedFinalizedDraftIds: [],
    output: 'visible-text' })).toThrow('GENERATION_AGENT_REGISTRATION_REQUIRED')
})

it('keeps the budget and root of a saved planning child across reopen', async () => {
  const f = fixture()
  const { child } = f.savedWorkflow('generate_blueprint')
  f.repository.pause(child.rootActionId)
  const resumed = await f.reopenStorage().resume(child)
  expect(resumed.ledger!.policy).toEqual(MAIN_GENERATION_POLICY.budget)
  expect(resumed.handle.rootActionId).toBe(child.rootActionId)
})

it('advances the source bindings of all prior Agent rounds after a child writes', () => {
  const f = fixture()
  const { child, rounds } = f.savedWorkflow('generate_blueprint', 3)
  f.db.transaction(() => f.owner.withAgentChildEffect(child, () =>
    f.db.prepare('UPDATE blueprints SET title=? WHERE chapter_number=1').run('子任务已写入')))()
  expect(f.db.prepare('SELECT title FROM blueprints WHERE chapter_number=1').pluck().get()).toBe('子任务已写入')
  for (const { attemptId } of rounds) {
    const transition = f.db.prepare("SELECT json_extract(usage_receipt_json,'$.agentSourceTransition') FROM generation_attempts WHERE attempt_id=?")
      .pluck().get(attemptId) as string
    const { beforeHash, afterHash, binding } = JSON.parse(transition)
    expect(afterHash).toBe(textHash(JSON.stringify(binding)))
    expect(afterHash).not.toBe(beforeHash)
  }
  const effect = vi.fn()
  f.db.transaction(() => f.owner.withAgentChildEffect(child, effect))()
  f.db.prepare('UPDATE project_core SET genre=?').run('外部修改')
  expect(() => f.db.transaction(() => f.owner.withAgentChildEffect(child, effect))()).toThrow('GENERATION_AGENT_SOURCE_CHANGED')
  expect(effect).toHaveBeenCalledTimes(1)
})

it('Agent 写稿留下的恢复稿在别章蓝图改过后保存不了，作者看到的说明讲清蓝图或设定改过和能做的事',async()=>{
 const draftText='清晨的街道渐渐苏醒，林岚带着昨日的线索走向城门。'
 const f = fixture(async (_request, options) => {
   options.onVisible({kind:'delta',text:draftText})
   return {finishReason:'stop',usage:null}
 })
 const { child: saved } = f.savedWorkflow('generate_draft')
 f.repository.pause(saved.rootActionId)
 const child = await f.owner.resume(saved)
 const drafted=await f.owner.execute({handle:child.handle,invocationNonce:'agent-draft',task:{purpose:'chapter-draft',output:'visible-text',messages:[{role:'user',content:'写第一章'}]}})
 f.owner.composeVisible(child.handle,[drafted.run.artifacts[0]!.artifactId],textHash(draftText),DRAFT_VISIBLE_TEXT_VERSION)
 const owner=f.reopenStorage()
 expect(owner.listRecovery().drafts.map(item=>item.view.handle.runId)).toContain(child.handle.runId)
 f.db.exec("INSERT INTO blueprints(chapter_number,title) VALUES(2,'作者新加的第二章')")
 const resumed=await owner.resume(child.handle)
 let failure: unknown
 try { owner.commitDraft({handle:resumed.handle,chapterNumber:1,source:'write',expectedCompositionHash:textHash(draftText)}) } catch (error) { failure=error }
 expect(failure).toHaveProperty('message','GENERATION_AGENT_SOURCE_CHANGED')
 const zh=displayedErrorMessage(shown('zh-CN'),failure),en=displayedErrorMessage(shown('en-US'),failure)
 expect(zh).not.toContain('旧版');expect(en).not.toMatch(/\bold\b/i)
 expect(zh).toContain('蓝图或设定改过');expect(zh).toContain('「不再恢复」')
 expect(en).toContain('blueprints or settings changed');expect(en).toContain('“Dismiss”')
})
