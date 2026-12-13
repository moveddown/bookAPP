import { afterEach, expect, it, vi } from 'vitest'
import { fenceProjectSession } from '../../database'
import { ImportRunRepository } from '../../repositories/import-run-repository'
import { BlueprintRepository } from '../../repositories/blueprint-repository'
import { verifyM04ImportEffectLedger } from '../../migrations/m04-import-effect-ledger'
import type { GenerationRunServiceDependencies } from '../generation-run-service'
import { blueprintEffect, blueprintSlot, commitSlot, generateSlot, importGenerationFixture, model, openSlot, rootBudget, runBlueprints, runGlobal, runStyle, stop, type ImportGenerationFixture } from './import-generation-fixture'

vi.mock('../../database', async importOriginal => ({ ...await importOriginal<typeof import('../../database')>(), getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn() }))
const cleanup: (() => void)[] = []
afterEach(() => { for (const dispose of cleanup.splice(0)) dispose(); vi.restoreAllMocks() })

const RUN = '长篇导入'
const hang: GenerationRunServiceDependencies['dispatch'] = (_request, options) => new Promise((_resolve, reject) => {
  options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
})

async function interruptedAtSecondBatch(f: ImportGenerationFixture, dispatch = hang) {
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  f.current.dispatch = dispatch
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const slot = blueprintSlot(RUN, f.chapters.slice(5))
  const { handle, receipt } = generateSlot(f, slot, execution)
  await vi.waitFor(() => expect(f.db.prepare("SELECT COUNT(*) FROM generation_attempts WHERE json_extract(attempt_json,'$.status')='dispatch-marked'").pluck().get()).toBe(1))
  return { execution, slot, handle, receipt }
}

async function continueAndFinish(f: ImportGenerationFixture, owner = f.owner) {
  f.current.dispatch = stop
  await runBlueprints(f, f.chapters.slice(5), RUN, owner, '继续导入的执行者')
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
  expect(f.db.prepare('SELECT title FROM blueprints WHERE chapter_number=10').pluck().get()).toBe('推演10')
  expect(f.spy).toHaveBeenCalledTimes(5)
}

it.each(['关窗口', '杀进程'] as const)('导入请求途中%s后重新打开作品，「继续导入」接着跑完，已提交的批次不重做', async how => {
  const f = importGenerationFixture(cleanup, 10)
  const { receipt } = await interruptedAtSecondBatch(f)
  receipt.catch(() => undefined)
  if (how === '关窗口') f.owner.suspendForProjectClose()
  fenceProjectSession(f.db)
  await continueAndFinish(f, f.openOwner('epoch-2'))
}, 60_000)

it('请求途中活动时长用完、根被阻断后，「继续导入」接着跑完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const rootActionId = f.db.prepare('SELECT root_action_id FROM generation_roots').pluck().get() as string
  f.db.prepare('UPDATE generation_roots SET active_elapsed_ms=? WHERE root_action_id=?').run(rootBudget(f, rootActionId).maxActiveElapsedMs - 200, rootActionId)
  f.current.dispatch = hang
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const { receipt } = generateSlot(f, blueprintSlot(RUN, f.chapters.slice(5)), execution)
  expect((await receipt).outcome).toMatchObject({ status: 'incomplete', receipt: { failureCode: 'ROOT_BUDGET_EXHAUSTED' } })
  ImportRunRepository.fail(RUN, 'blueprints', { code: 'IMPORT_RUN_FAILED' }, execution)
  await continueAndFinish(f)
}, 60_000)

it('两次请求之间活动时长已用完时，「继续导入」接着跑完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const rootActionId = f.db.prepare('SELECT root_action_id FROM generation_roots').pluck().get() as string
  f.db.prepare('UPDATE generation_roots SET active_elapsed_ms=? WHERE root_action_id=?').run(rootBudget(f, rootActionId).maxActiveElapsedMs, rootActionId)
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const { receipt } = generateSlot(f, blueprintSlot(RUN, f.chapters.slice(5)), execution, f.owner, rootActionId)
  await expect(receipt).rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
  ImportRunRepository.fail(RUN, 'blueprints', { code: 'IMPORT_RUN_FAILED' }, execution)
  f.spy.mockClear()
  f.current.dispatch = stop
  await runBlueprints(f, f.chapters.slice(5), RUN, f.owner, '继续导入的执行者')
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
  expect(f.spy).toHaveBeenCalledTimes(1)
}, 60_000)

it('导入中点取消后，「继续导入」接着跑完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { execution, handle, receipt } = await interruptedAtSecondBatch(f)
  ImportRunRepository.requestCancel(RUN, execution)
  f.owner.cancel(handle)
  expect((await receipt).outcome.status).not.toBe('completed')
  ImportRunRepository.cancelAtBoundary(RUN, execution)
  await continueAndFinish(f)
}, 60_000)

it('导入中点取消后，这一批剩下的开槽和请求都报取消码，不发请求', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const opened = openSlot(f, blueprintSlot(RUN, f.chapters.slice(5, 8)), execution)
  ImportRunRepository.requestCancel(RUN, execution)
  f.spy.mockClear()

  await expect(f.owner.executeImportGeneration({ execution, handle: opened, ordinal: 0,
    task: { purpose: 'import-blueprints', output: 'structured-data', messages: [{ role: 'user', content: '推演参考小说' }] } })).rejects.toThrow('GENERATION_ACTION_CANCELLED')
  expect(() => openSlot(f, blueprintSlot(RUN, f.chapters.slice(8)), execution)).toThrow('GENERATION_ACTION_CANCELLED')
  expect(f.spy).not.toHaveBeenCalled()
}, 60_000)

it('请求确实还在发出时再点「继续导入」：拒绝，原请求结束后照常提交', async () => {
  const f = importGenerationFixture(cleanup, 10)
  let release!: () => void
  const { execution, slot, handle, receipt } = await interruptedAtSecondBatch(f, (_request, options) => new Promise(resolve => {
    release = () => { options.onVisible({ kind: 'delta', text: '{"合成":"结果"}' }); resolve({ finishReason: 'stop', usage: null }) }
  }))
  expect(() => ImportRunRepository.startOrResume(RUN, '另一个执行者')).toThrow('IMPORT_RUN_EXECUTOR_BUSY')
  release()
  expect((await receipt).outcome.status).toBe('completed')
  commitSlot(f, slot, execution, blueprintEffect(RUN, f.chapters.slice(5))(handle))
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
}, 60_000)

it('中断那一批的生成记录读不出时只重做这一批，「继续导入」照样跑完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { receipt } = await interruptedAtSecondBatch(f)
  receipt.catch(() => undefined)
  fenceProjectSession(f.db)
  const owner = f.openOwner('epoch-2')
  f.db.prepare("UPDATE generation_attempts SET usage_receipt_json='{}' WHERE json_extract(attempt_json,'$.status')='unknown'").run()
  await continueAndFinish(f, owner)
}, 60_000)

async function completedSecondBatch(f: ImportGenerationFixture) {
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const { handle, receipt } = generateSlot(f, blueprintSlot(RUN, f.chapters.slice(5)), execution)
  const outcome = (await receipt).outcome
  expect(outcome.status).toBe('completed')
  return { execution, handle, artifactId: outcome.receipt.visibleArtifact.artifactId }
}

it('模型正常结束但输出没通过校验（渲染端丢弃了候选），「继续导入」重新请求这一批并跑完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { execution, handle, artifactId } = await completedSecondBatch(f)
  f.owner.discardCandidate(handle, artifactId)
  ImportRunRepository.fail(RUN, 'blueprints', { code: 'IMPORT_RUN_FAILED' }, execution)
  await continueAndFinish(f)
}, 60_000)

it('模型正常结束、还没提交时进程退出：「继续导入」复用这次结果，不再发请求', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await completedSecondBatch(f)
  fenceProjectSession(f.db)
  f.current.dispatch = stop
  await runBlueprints(f, f.chapters.slice(5), RUN, f.openOwner('epoch-2'), '继续导入的执行者')
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
  expect(f.spy).toHaveBeenCalledTimes(4)
}, 60_000)

it('模型正常结束、还没提交时进程退出，之后这次输出的正文被改动：「继续导入」不复用它，为这一批重新请求并跑完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { artifactId } = await completedSecondBatch(f)
  fenceProjectSession(f.db)
  f.db.prepare("UPDATE generation_artifacts SET artifact_json=json_set(artifact_json,'$.text','篡改') WHERE artifact_id=?").run(artifactId)
  await continueAndFinish(f, f.openOwner('epoch-2'))
}, 60_000)

it('同一工作流里两次请求之间额度用完：刚开的这一批仍读得到上下文，请求时报额度用完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const rootActionId = f.db.prepare('SELECT root_action_id FROM generation_roots').pluck().get() as string
  f.db.prepare('UPDATE generation_roots SET active_elapsed_ms=? WHERE root_action_id=?').run(rootBudget(f, rootActionId).maxActiveElapsedMs, rootActionId)
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const slot = blueprintSlot(RUN, f.chapters.slice(5))
  const { handle, receipt } = generateSlot(f, slot, execution, f.owner, rootActionId)
  await expect(receipt).rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
  expect(f.owner.readImportGeneration(slot, handle.runId)?.view.handle.runId).toBe(handle.runId)
}, 60_000)

it('最后一次允许的请求已合法结束、还没提交时进程退出：根额度已用完，「继续导入」重放这次结果并提交，不再发请求', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { handle } = await completedSecondBatch(f)
  f.db.prepare('UPDATE generation_roots SET active_elapsed_ms=? WHERE root_action_id=?').run(rootBudget(f, handle.rootActionId).maxActiveElapsedMs, handle.rootActionId)
  fenceProjectSession(f.db)
  f.current.dispatch = stop
  await runBlueprints(f, f.chapters.slice(5), RUN, f.openOwner('epoch-2'), '继续导入的执行者')
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
  expect(f.spy).toHaveBeenCalledTimes(4)
}, 60_000)

it('重放的结果还不够、这一批要再发请求而根额度已用完：这次报额度用完，再点「继续导入」为这一批重开并跑完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { handle } = await completedSecondBatch(f)
  f.db.prepare('UPDATE generation_roots SET active_elapsed_ms=? WHERE root_action_id=?').run(rootBudget(f, handle.rootActionId).maxActiveElapsedMs, handle.rootActionId)
  fenceProjectSession(f.db)
  const owner = f.openOwner('epoch-2')
  const execution = ImportRunRepository.startOrResume(RUN, '继续导入的执行者').execution
  const slot = blueprintSlot(RUN, f.chapters.slice(5))
  const task = { purpose: 'import-blueprints', output: 'structured-data' as const, messages: [{ role: 'user' as const, content: '推演参考小说' }] }
  const replayed = openSlot(f, slot, execution, owner)
  expect(replayed.runId).toBe(handle.runId)
  expect((await owner.executeImportGeneration({ execution, handle: replayed, ordinal: 0, task })).outcome.status).toBe('completed')
  await expect(owner.executeImportGeneration({ execution, handle: replayed, ordinal: 1, task })).rejects.toThrow('ROOT_BUDGET_EXHAUSTED')
  ImportRunRepository.fail(RUN, 'blueprints', { code: 'IMPORT_RUN_FAILED' }, execution)
  await continueAndFinish(f, owner)
}, 60_000)

const blank: GenerationRunServiceDependencies['dispatch'] = async () => ({ finishReason: 'stop', usage: null })
const blueprintTask = { purpose: 'import-blueprints', output: 'structured-data' as const, messages: [{ role: 'user' as const, content: '推演参考小说' }] }

async function secondBatchAttempts(f: ImportGenerationFixture, dispatches: GenerationRunServiceDependencies['dispatch'][]) {
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const slot = blueprintSlot(RUN, f.chapters.slice(5))
  const handle = openSlot(f, slot, execution)
  for (const [ordinal, dispatch] of dispatches.entries()) {
    f.current.dispatch = dispatch
    expect((await f.owner.executeImportGeneration({ execution, handle, ordinal, task: blueprintTask })).outcome.status).toBe('completed')
  }
  return { execution, slot, handle }
}

it('一批的首次回复是空白、拆成两半后都合法：这一批照常提交', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { execution, slot, handle } = await secondBatchAttempts(f, [blank, stop, stop])
  commitSlot(f, slot, execution, blueprintEffect(RUN, f.chapters.slice(5))(handle))
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
}, 60_000)

it('空白回复后拆出的前一半已合法结束、进程退出：「继续导入」重放已有结果，只补发后一半的请求', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { slot } = await secondBatchAttempts(f, [blank, stop])
  fenceProjectSession(f.db)
  const owner = f.openOwner('epoch-2')
  f.spy.mockClear()
  f.current.dispatch = stop
  const execution = ImportRunRepository.startOrResume(RUN, '继续导入的执行者').execution
  let handle = openSlot(f, slot, execution, owner)
  for (const ordinal of [0, 1, 2]) handle = (await owner.executeImportGeneration({ execution, handle, ordinal, task: blueprintTask })).run.handle
  commitSlot(f, slot, execution, blueprintEffect(RUN, f.chapters.slice(5))(handle), owner)
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
  expect(f.spy).toHaveBeenCalledTimes(1)
}, 60_000)

it('这一批只收到空白回复就中断了：「继续导入」不复用这次运行，为这一批重新请求并跑完', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await secondBatchAttempts(f, [blank])
  fenceProjectSession(f.db)
  f.spy.mockClear()
  f.current.dispatch = stop
  await runBlueprints(f, f.chapters.slice(5), RUN, f.openOwner('epoch-2'), '继续导入的执行者')
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
  expect(f.spy).toHaveBeenCalledTimes(1)
}, 60_000)

const EFFECT_TABLES = ['blueprints', 'import_run_receipts', 'import_effect_ledger', 'blueprint_commit_operations', 'blueprint_character_sync_operations', 'import_run_chapters']
const effects = (f: ImportGenerationFixture) => Object.fromEntries(EFFECT_TABLES.map(table => [table, f.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]))
const blueprintChapters = (f: ImportGenerationFixture) => f.db.prepare('SELECT chapter_number FROM blueprints ORDER BY chapter_number').pluck().all()

async function clearedWhileSecondBatchInFlight(f: ImportGenerationFixture) {
  let land!: () => void
  const old = await interruptedAtSecondBatch(f, (_request, options) => new Promise(resolve => {
    land = () => { options.onVisible({ kind: 'delta', text: '{"合成":"结果"}' }); resolve({ finishReason: 'stop', usage: null }) }
  }))
  f.db.prepare('UPDATE import_runs SET lease_expires_at=0 WHERE id=?').run(RUN)
  BlueprintRepository.clearAll()
  expect(blueprintChapters(f)).toEqual([])
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
  const late = old.receipt.then(() => undefined, () => undefined)
  return { ...old, land: () => { land(); return late } }
}

async function continueAfterClear(f: ImportGenerationFixture) {
  f.current.dispatch = stop
  const execution = ImportRunRepository.startOrResume(RUN, '继续导入的执行者').execution
  const kept = blueprintSlot(RUN, f.chapters.slice(0, 5))
  ImportRunRepository.commitEffectReceipt(RUN, 'blueprints', kept.batchId, execution, Date.now(), f.owner.assertImportGenerationSources)
  const slot = blueprintSlot(RUN, f.chapters.slice(5))
  const { handle, receipt } = generateSlot(f, slot, execution)
  expect((await receipt).outcome.status).toBe('completed')
  commitSlot(f, slot, execution, blueprintEffect(RUN, f.chapters.slice(5))(handle))
  expect(blueprintChapters(f)).toEqual(f.chapters.map(chapter => chapter.number))
  return { execution, handle }
}

it('#1008 旧批次请求还在途时清空全部蓝图：「继续导入」照样导完全部章节，旧请求晚到的结果不写入', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const old = await clearedWhileSecondBatchInFlight(f)

  const resumed = await continueAfterClear(f)
  const before = effects(f)
  await old.land()

  const oldEffect = blueprintEffect(RUN, f.chapters.slice(5))(old.handle)
  expect(() => commitSlot(f, old.slot, old.execution, oldEffect)).toThrow('IMPORT_RUN_EXECUTION_STALE')
  expect(() => commitSlot(f, old.slot, resumed.execution, oldEffect)).toThrow('IMPORT_RUN_RECEIPT_CONFLICT')
  expect(effects(f)).toEqual(before)
}, 60_000)

it('#1008 清空后旧请求先结束、再点「继续导入」：晚到的结果不写入，新导入不和旧批次共用预算', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const old = await clearedWhileSecondBatchInFlight(f)
  await old.land()
  const before = effects(f)

  const oldEffect = { runId: RUN, stage: 'blueprints' as const, batchId: old.slot.batchId, ...blueprintEffect(RUN, f.chapters.slice(5))(old.handle) }
  const prepareOld = (execution: typeof old.execution) => () => ImportRunRepository.prepareEffectReceipt(oldEffect, execution, Date.now(), f.owner.assertImportGenerationSources)
  expect(prepareOld(old.execution)).toThrow('IMPORT_RUN_EXECUTION_STALE')
  expect(prepareOld(ImportRunRepository.startOrResume(RUN, '继续导入的执行者').execution)).toThrow('GENERATION_IMPORT_EFFECT_STALE')
  expect(effects(f)).toEqual(before)
  const resumed = await continueAfterClear(f)

  expect(resumed.handle.rootActionId).not.toBe(old.handle.rootActionId)
}, 60_000)

it('#1008 清空后指名沿用旧根：拒绝，不在已退役的根下开新运行', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const old = await clearedWhileSecondBatchInFlight(f)
  const execution = ImportRunRepository.startOrResume(RUN, '继续导入的执行者').execution
  const runs = f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()

  expect(() => openSlot(f, old.slot, execution, f.owner, old.handle.rootActionId)).toThrow('GENERATION_IMPORT_ROOT_CHANGED')
  expect(f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()).toBe(runs)
  await old.land()
}, 60_000)

const SOURCE_CHANGES = [
  ['角色名单（project_core.characters_arch）', (f: ImportGenerationFixture) => {
    const before = f.db.prepare("SELECT characters_arch FROM project_core WHERE id='main'").pluck().get() as string | null
    f.db.prepare("UPDATE project_core SET characters_arch=? WHERE id='main'").run('已批准导入角色：林岚（主角）')
    return () => { f.db.prepare("UPDATE project_core SET characters_arch=? WHERE id='main'").run(before) }
  }],
  ['作品设定（project_core.global_guidance）', (f: ImportGenerationFixture) => {
    const before = f.db.prepare("SELECT global_guidance FROM project_core WHERE id='main'").pluck().get() as string | null
    f.db.prepare("UPDATE project_core SET global_guidance=? WHERE id='main'").run('更克制、偏悬疑叙事')
    return () => { f.db.prepare("UPDATE project_core SET global_guidance=? WHERE id='main'").run(before) }
  }],
  ['模型参数（temperature）', () => {
    const before = model.temperature
    model.temperature = 0.25
    const restore = () => { model.temperature = before }
    cleanup.push(restore)
    return restore
  }],
] as const

it.each(SOURCE_CHANGES)('#1135 未提交批次完成期间%s改变：旧输出拒绝写入，「继续导入」只重跑这一批并提交，且回退来源后旧句柄仍不可提交', async (label, mutateSource) => {
  const f = importGenerationFixture(cleanup, 10)
  const secondBatch = f.chapters.slice(5)
  const slot = blueprintSlot(RUN, secondBatch)
  const { execution, handle: oldHandle } = await completedSecondBatch(f)

  const revert = mutateSource(f)
  const prepareOld = (lease: typeof execution) => () => ImportRunRepository.prepareEffectReceipt(
    { runId: RUN, stage: 'blueprints', batchId: slot.batchId, ...blueprintEffect(RUN, secondBatch)(oldHandle) },
    lease, Date.now(), f.owner.assertImportGenerationSources,
  )
  expect(prepareOld(execution)).toThrow(label.startsWith('模型') ? 'GENERATION_IMPORT_EFFECT_MODEL_CHANGED' : 'GENERATION_IMPORT_EFFECT_SOURCE_CHANGED')
  expect(ImportRunRepository.getEffectReceipt(RUN, 'blueprints', slot.batchId)).toBeNull()
  expect(blueprintChapters(f)).toEqual([1, 2, 3, 4, 5])
  ImportRunRepository.fail(RUN, 'blueprints', { code: 'GENERATION_IMPORT_EFFECT_SOURCE_CHANGED' }, execution)

  f.spy.mockClear()
  f.current.dispatch = stop
  const resumedExecution = ImportRunRepository.startOrResume(RUN, '继续导入的执行者').execution
  expect(f.owner.readImportGeneration(slot)).toBeNull()
  const newHandle = openSlot(f, slot, resumedExecution)
  expect(newHandle.runId).not.toBe(oldHandle.runId)

  revert()
  expect(prepareOld(resumedExecution)).toThrow('GENERATION_IMPORT_EFFECT_STALE')
  expect(ImportRunRepository.getEffectReceipt(RUN, 'blueprints', slot.batchId)).toBeNull()

  mutateSource(f)
  expect((await f.owner.executeImportGeneration({ execution: resumedExecution, handle: newHandle, ordinal: 0, task: blueprintTask })).outcome.status).toBe('completed')
  commitSlot(f, slot, resumedExecution, blueprintEffect(RUN, secondBatch)(newHandle))
  expect(f.spy).toHaveBeenCalledTimes(1)
  expect(blueprintChapters(f)).toEqual(f.chapters.map(chapter => chapter.number))
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
}, 60_000)

it.each(SOURCE_CHANGES)('#1135 0 次请求的未提交批次在%s改变后，「继续导入」重开新运行只跑这一批且旧句柄不可再用', async (_label, mutateSource) => {
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const secondBatch = f.chapters.slice(5)
  const slot = blueprintSlot(RUN, secondBatch)
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const oldHandle = openSlot(f, slot, execution)

  mutateSource(f)
  ImportRunRepository.fail(RUN, 'blueprints', { code: 'GENERATION_IMPORT_EFFECT_SOURCE_CHANGED' }, execution)

  f.spy.mockClear()
  f.current.dispatch = stop
  const resumedExecution = ImportRunRepository.startOrResume(RUN, '继续导入的执行者').execution
  expect(f.owner.readImportGeneration(slot)).toBeNull()
  const newHandle = openSlot(f, slot, resumedExecution)
  expect(newHandle.runId).not.toBe(oldHandle.runId)

  await expect(f.owner.executeImportGeneration({ execution: resumedExecution, handle: oldHandle, ordinal: 0, task: blueprintTask }))
    .rejects.toThrow('GENERATION_IMPORT_EFFECT_STALE')

  expect((await f.owner.executeImportGeneration({ execution: resumedExecution, handle: newHandle, ordinal: 0, task: blueprintTask })).outcome.status).toBe('completed')
  commitSlot(f, slot, resumedExecution, blueprintEffect(RUN, secondBatch)(newHandle))
  expect(f.spy).toHaveBeenCalledTimes(1)
  expect(blueprintChapters(f)).toEqual(f.chapters.map(chapter => chapter.number))
}, 60_000)
