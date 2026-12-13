import { afterEach, expect, it, vi } from 'vitest'
import { fenceProjectSession } from '../../database'
import { ImportRunRepository } from '../../repositories/import-run-repository'
import { verifyM04ImportEffectLedger } from '../../migrations/m04-import-effect-ledger'
import type { ImportRunChapterSnapshot, ImportRunExecutionLease } from '../../../src/shared/import-run'
import { blueprintEffect, blueprintSlot, commitSlot, generateSlot, globalEffect, importGenerationFixture, model, openSlot, runBlueprints, runGlobal, runStyle, stop, styleEffect, type ImportGenerationFixture } from './import-generation-fixture'

vi.mock('../../database', async importOriginal => ({ ...await importOriginal<typeof import('../../database')>(), getProjectDb: vi.fn(), getCurrentProjectPath: vi.fn() }))
const cleanup: (() => void)[] = []
afterEach(() => { for (const dispose of cleanup.splice(0)) dispose(); vi.restoreAllMocks() })

const RUN = '长篇导入'
const task = { purpose: 'import-blueprints', output: 'structured-data' as const, messages: [{ role: 'user' as const, content: '推演参考小说' }] }
type Owner = ImportGenerationFixture['owner']
const OTHER_EFFECT_TABLES = ['blueprints', 'blueprint_commit_operations', 'blueprint_character_sync_operations', 'project_core', 'characters']
const otherEffects = (f: ImportGenerationFixture) => Object.fromEntries(OTHER_EFFECT_TABLES.map(table => [table, f.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]))
const blueprintRows = (f: ImportGenerationFixture) => f.db.prepare('SELECT chapter_number,title FROM blueprints ORDER BY chapter_number').all()
const receiptOf = (batch: readonly ImportRunChapterSnapshot[]) => ImportRunRepository.getEffectReceipt(RUN, 'blueprints', blueprintSlot(RUN, batch).batchId)

const SOURCE_CHANGES = [
  ['模型温度', () => { const before = model.temperature; model.temperature = 0.25; cleanup.push(() => { model.temperature = before }) }],
  ['作品设定', (f: ImportGenerationFixture) => { f.db.prepare("UPDATE project_core SET global_guidance='改过' WHERE id='main'").run() }],
] as const

function startOrResume(owner: Owner, executor: string) {
  return ImportRunRepository.startOrResume(RUN, executor, Date.now(), undefined, (handle, slot) => owner.assertImportGenerationSources(handle, slot, true)).execution
}

async function continueImport(f: ImportGenerationFixture, owner: Owner, batches: readonly (readonly ImportRunChapterSnapshot[])[]) {
  const execution = startOrResume(owner, '继续导入')
  for (const batch of batches) {
    const slot = blueprintSlot(RUN, batch)
    if (ImportRunRepository.getEffectReceipt(RUN, 'blueprints', slot.batchId)) {
      ImportRunRepository.commitEffectReceipt(RUN, 'blueprints', slot.batchId, execution, Date.now(), (handle, at) => owner.assertImportGenerationSources(handle, at, true))
      continue
    }
    let handle = openSlot(f, slot, execution, owner)
    handle = (await owner.executeImportGeneration({ execution, handle, ordinal: 0, task })).run.handle
    commitSlot(f, slot, execution, blueprintEffect(RUN, batch)(handle), owner)
  }
}

async function preparedSecondBatch(f: ImportGenerationFixture): Promise<{ execution: ImportRunExecutionLease }> {
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const batch = f.chapters.slice(5, 10)
  const { handle, receipt } = generateSlot(f, blueprintSlot(RUN, batch), execution)
  expect((await receipt).outcome.status).toBe('completed')
  ImportRunRepository.prepareEffectReceipt({ runId: RUN, stage: 'blueprints', batchId: blueprintSlot(RUN, batch).batchId, ...blueprintEffect(RUN, batch)(handle) },
    execution, Date.now(), f.owner.assertImportGenerationSources)
  return { execution }
}

it('prepare 只冻结结果，不写蓝图、角色和作品设定', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const batch = f.chapters.slice(5)
  const { handle, receipt } = generateSlot(f, blueprintSlot(RUN, batch), execution)
  expect((await receipt).outcome.status).toBe('completed')
  const before = otherEffects(f)

  ImportRunRepository.prepareEffectReceipt({ runId: RUN, stage: 'blueprints', batchId: blueprintSlot(RUN, batch).batchId, ...blueprintEffect(RUN, batch)(handle) },
    execution, Date.now(), f.owner.assertImportGenerationSources)

  expect(receiptOf(batch)?.state).toBe('prepared')
  expect(otherEffects(f)).toEqual(before)
}, 60_000)

it.each(SOURCE_CHANGES)('prepare 之后、commit 之前%s变了，关闭再打开作品：点一次「继续导入」只重跑这一批，已提交的批次不重写', async (_label, change) => {
  const f = importGenerationFixture(cleanup, 15)
  await preparedSecondBatch(f)
  const firstBatch = blueprintRows(f)
  change(f)
  fenceProjectSession(f.db)
  const owner = f.openOwner('epoch-2')
  f.spy.mockClear()
  f.current.dispatch = stop

  await continueImport(f, owner, [f.chapters.slice(0, 5), f.chapters.slice(5, 10), f.chapters.slice(10)])

  expect(f.spy).toHaveBeenCalledTimes(2)
  expect(blueprintRows(f).slice(0, 5)).toEqual(firstBatch)
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(15)
  expect(receiptOf(f.chapters.slice(5, 10))?.state).toBe('committed')
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it('同一次导入里 commit 时才发现来源变了：报来源变化，点「继续导入」只重跑这一批', async () => {
  const f = importGenerationFixture(cleanup, 10)
  const { execution } = await preparedSecondBatch(f)
  const batch = f.chapters.slice(5)
  f.db.prepare("UPDATE project_core SET global_guidance='改过' WHERE id='main'").run()
  expect(() => ImportRunRepository.commitEffectReceipt(RUN, 'blueprints', blueprintSlot(RUN, batch).batchId, execution, Date.now(), f.owner.assertImportGenerationSources))
    .toThrow('GENERATION_IMPORT_EFFECT_SOURCE_CHANGED')
  ImportRunRepository.fail(RUN, 'blueprints', { code: 'GENERATION_IMPORT_EFFECT_SOURCE_CHANGED' }, execution)
  f.spy.mockClear()

  await continueImport(f, f.owner, [f.chapters.slice(0, 5), batch])

  expect(f.spy).toHaveBeenCalledTimes(1)
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it('prepare 之后来源没变：「继续导入」直接提交冻结的结果，不再发请求', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await preparedSecondBatch(f)
  fenceProjectSession(f.db)
  const owner = f.openOwner('epoch-2')
  f.spy.mockClear()

  await continueImport(f, owner, [f.chapters.slice(0, 5), f.chapters.slice(5)])

  expect(f.spy).not.toHaveBeenCalled()
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
}, 60_000)

it('prepare 之后模型被删：「继续导入」在写入时报模型缺失，冻结的结果留着，模型恢复后直接提交', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await preparedSecondBatch(f)
  fenceProjectSession(f.db)
  const missing = f.openOwner('epoch-2', () => null)

  const execution = startOrResume(missing, '继续导入')
  expect(receiptOf(f.chapters.slice(5))?.state).toBe('prepared')
  expect(() => ImportRunRepository.commitEffectReceipt(RUN, 'blueprints', blueprintSlot(RUN, f.chapters.slice(5)).batchId, execution, Date.now(),
    (handle, slot) => missing.assertImportGenerationSources(handle, slot, true))).toThrow('GENERATION_MODEL_MISSING')
  expect(receiptOf(f.chapters.slice(5))?.state).toBe('prepared')

  fenceProjectSession(f.db)
  const restored = f.openOwner('epoch-3')
  f.spy.mockClear()
  await continueImport(f, restored, [f.chapters.slice(0, 5), f.chapters.slice(5)])
  expect(f.spy).not.toHaveBeenCalled()
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
}, 60_000)

it('已请求未提交的一批在模型被删后：读这一批报模型缺失，不悄悄另开运行', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const slot = blueprintSlot(RUN, f.chapters.slice(5))
  expect((await generateSlot(f, slot, execution).receipt).outcome.status).toBe('completed')
  fenceProjectSession(f.db)
  const missing = f.openOwner('epoch-2', () => null)
  const runs = f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()

  expect(() => missing.readImportGeneration(slot)).toThrow('GENERATION_MODEL_MISSING')
  expect(() => openSlot(f, slot, ImportRunRepository.startOrResume(RUN, '继续导入').execution, missing)).toThrow('GENERATION_MODEL_MISSING')
  expect(f.db.prepare('SELECT COUNT(*) FROM generation_runs').pluck().get()).toBe(runs)
}, 60_000)

it.each([
  ['已请求未 prepare', false],
  ['已 prepare 未 commit', true],
] as const)('前一批已提交、第二批%s时来源变了，重启后「继续导入」推完剩下的批次', async (_label, prepared) => {
  const f = importGenerationFixture(cleanup, 20)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const stuck = f.chapters.slice(5, 10)
  const { handle, receipt } = generateSlot(f, blueprintSlot(RUN, stuck), execution)
  expect((await receipt).outcome.status).toBe('completed')
  if (prepared) ImportRunRepository.prepareEffectReceipt({ runId: RUN, stage: 'blueprints', batchId: blueprintSlot(RUN, stuck).batchId, ...blueprintEffect(RUN, stuck)(handle) },
    execution, Date.now(), f.owner.assertImportGenerationSources)
  const firstBatch = blueprintRows(f)
  f.db.prepare("UPDATE project_core SET global_guidance='改过' WHERE id='main'").run()
  fenceProjectSession(f.db)
  const owner = f.openOwner('epoch-2')
  f.spy.mockClear()
  f.current.dispatch = stop

  await continueImport(f, owner, [0, 5, 10, 15].map(start => f.chapters.slice(start, start + 5)))

  expect(f.spy).toHaveBeenCalledTimes(3)
  expect(blueprintRows(f).slice(0, 5)).toEqual(firstBatch)
  expect(f.db.prepare('SELECT chapter_number FROM blueprints ORDER BY chapter_number').pluck().all()).toEqual(f.chapters.map(chapter => chapter.number))
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it.each([
  ['依据的来源变了', 'GENERATION_IMPORT_EFFECT_SOURCE_CHANGED', (f: ImportGenerationFixture) => { f.db.prepare("UPDATE project_core SET global_guidance='改过' WHERE id='main'").run() }],
  ['依据的模型设置变了', 'GENERATION_IMPORT_EFFECT_MODEL_CHANGED', () => { SOURCE_CHANGES[0][1]() }],
  ['这次运行已取消', 'GENERATION_IMPORT_EFFECT_STALE', (f: ImportGenerationFixture, handle: ReturnType<typeof openSlot>) => { f.owner.cancel(handle) }],
  ['结果被渲染端丢弃', 'GENERATION_IMPORT_EFFECT_STALE', (f: ImportGenerationFixture, handle: ReturnType<typeof openSlot>, artifactId: string) => { f.owner.discardCandidate(handle, artifactId) }],
] as const)('已请求的一批在 prepare 时%s：报 %s，「继续导入」只重跑这一批', async (_label, code, invalidate) => {
  const f = importGenerationFixture(cleanup, 10)
  await runGlobal(f)
  await runStyle(f)
  await runBlueprints(f, f.chapters.slice(0, 5))
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const batch = f.chapters.slice(5)
  const slot = blueprintSlot(RUN, batch)
  const { handle, receipt } = generateSlot(f, slot, execution)
  const outcome = (await receipt).outcome
  expect(outcome.status).toBe('completed')
  invalidate(f, handle, outcome.status === 'completed' ? outcome.receipt.visibleArtifact.artifactId : '')

  expect(() => ImportRunRepository.prepareEffectReceipt({ runId: RUN, stage: 'blueprints', batchId: slot.batchId, ...blueprintEffect(RUN, batch)(handle) },
    execution, Date.now(), f.owner.assertImportGenerationSources)).toThrow(code)
  ImportRunRepository.fail(RUN, 'blueprints', { code }, execution)
  f.spy.mockClear()
  f.current.dispatch = stop

  await continueImport(f, f.owner, [f.chapters.slice(0, 5), batch])
  expect(f.spy).toHaveBeenCalledTimes(1)
  expect(f.db.prepare('SELECT COUNT(*) FROM blueprints').pluck().get()).toBe(10)
}, 60_000)

it.each([
  ['global', async () => {}, (f: ImportGenerationFixture) => globalEffect(f, RUN)],
  ['style', async (f: ImportGenerationFixture) => { await runGlobal(f) }, () => styleEffect],
] as const)('%s 阶段 prepare 之后来源变了：prepare 不写作品数据，重启后点一次「继续导入」只重跑这一步', async (stage, before, effectOf) => {
  const f = importGenerationFixture(cleanup, 5)
  await before(f)
  const execution = ImportRunRepository.startOrResume(RUN, '合成执行器').execution
  const slot = { runId: RUN, stage, batchId: 'done' }
  const { handle, receipt } = generateSlot(f, slot, execution)
  expect((await receipt).outcome.status).toBe('completed')
  const untouched = otherEffects(f)
  ImportRunRepository.prepareEffectReceipt({ ...slot, ...effectOf(f)(handle) }, execution, Date.now(), f.owner.assertImportGenerationSources)
  expect(otherEffects(f)).toEqual(untouched)
  SOURCE_CHANGES[0][1]()
  fenceProjectSession(f.db)
  const owner = f.openOwner('epoch-2')
  f.spy.mockClear()

  const resumed = startOrResume(owner, '继续导入')
  expect(ImportRunRepository.getEffectReceipt(RUN, stage, 'done')).toBeNull()
  const next = generateSlot(f, slot, resumed, owner)
  expect((await next.receipt).outcome.status).toBe('completed')
  commitSlot(f, slot, resumed, effectOf(f)(next.handle), owner)

  expect(f.spy).toHaveBeenCalledTimes(1)
  expect(ImportRunRepository.getEffectReceipt(RUN, stage, 'done')?.state).toBe('committed')
  expect(verifyM04ImportEffectLedger(f.db)).toBe(true)
}, 60_000)

it('prepared 收据本身损坏时，「继续导入」的起点不删它，写入时照常报收据损坏', async () => {
  const f = importGenerationFixture(cleanup, 10)
  await preparedSecondBatch(f)
  const batchId = blueprintSlot(RUN, f.chapters.slice(5)).batchId
  f.db.prepare("UPDATE import_run_receipts SET payload_hash=? WHERE run_id=? AND batch_id=?").run('0'.repeat(64), RUN, batchId)
  f.db.prepare("UPDATE project_core SET global_guidance='改过' WHERE id='main'").run()
  fenceProjectSession(f.db)
  const owner = f.openOwner('epoch-2')

  const execution = startOrResume(owner, '继续导入')
  expect(f.db.prepare('SELECT state FROM import_run_receipts WHERE run_id=? AND batch_id=?').pluck().get(RUN, batchId)).toBe('prepared')
  expect(() => ImportRunRepository.commitEffectReceipt(RUN, 'blueprints', batchId, execution, Date.now(),
    (handle, slot) => owner.assertImportGenerationSources(handle, slot, true))).toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
}, 60_000)
