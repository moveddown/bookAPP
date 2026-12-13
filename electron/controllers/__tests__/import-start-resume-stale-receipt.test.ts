import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile, ProjectSessionContext } from '../../../src/shared/ipc-channels'
import { createImportRunChapterBatchCheckpointId, type ImportRunChapterSnapshot, type ImportRunExecutionLease } from '../../../src/shared/import-run'
import type { MainGenerationRunHandle } from '../../../src/services/generation/generation-runtime'
type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const mocks = vi.hoisted(() => ({ handlers: new Map<string, Handler>(), globalRoot: '' }))
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => mocks.handlers.set(channel, handler) } }))
vi.mock('../../services/app-data-locator', () => ({ getGlobalDataRoot: () => mocks.globalRoot }))
vi.mock('../kb-controller', () => ({ getEmbeddingConfig: () => null, getRerankConfig: () => ({ kind: 'none', reason: 'not-configured' }) }))
import { registerGenerationController } from '../generation-controller'
import { registerDatabaseController } from '../db-controller'
import { ModelExecutionLeaseRegistry } from '../../services/model-execution-lease'
import { projectAccess } from '../../services/project-access'
import { createProjectDatabase, initProjectDatabase, closeProjectDatabase, getProjectDb } from '../../database'
import { ImportRunRepository } from '../../repositories/import-run-repository'

const model: ModelProfile = { id: 'fixture', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1',
  baseUrl: 'https://api.openai.com/v1', apiKey: 'synthetic-only', maxTokens: 1024, temperature: 0.7, purposes: ['generation'] }
const sender = { isDestroyed: () => false, send: vi.fn() }
const RUN = '参考导入'
let root: string, session: ProjectSessionContext, project: ReturnType<typeof projectAccess.createProject>

function chapter(number: number): ImportRunChapterSnapshot {
  const content = `第${number}章 海港`
  return { number, title: `海港${number}`, content, contentSize: Buffer.byteLength(content), contentFingerprint: createHash('sha256').update(content).digest('hex') }
}
const chapters = [1, 2, 3].map(chapter)
const batchId = createImportRunChapterBatchCheckpointId(chapters)

beforeAll(() => {
  registerGenerationController({ modelExecutionLeases: new ModelExecutionLeaseRegistry({ loadModel: () => model }), loadModel: () => model, rememberContextWindow: () => {} })
  registerDatabaseController()
})
beforeEach(() => {
  const cache = path.resolve('.runtime/.cache/import-start-resume')
  fs.mkdirSync(cache, { recursive: true })
  root = fs.mkdtempSync(path.join(cache, 'ipc-'))
  mocks.globalRoot = path.join(root, 'global'); fs.mkdirSync(mocks.globalRoot)
  project = projectAccess.createProject(root, '合成小说')
  createProjectDatabase(project.rootPath); initProjectDatabase(project.rootPath)
  getProjectDb()!.exec("INSERT INTO project_core(id,project_name,global_guidance) VALUES('main','合成小说','保留作者事实')")
  session = { projectId: project.projectId, projectPath: project.rootPath, leaseId: projectAccess.beginSession(project).leaseId }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"合成":"结果"}' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`))
    controller.close()
  } }) })))
})
afterEach(() => { closeProjectDatabase(); projectAccess.invalidateCurrentSession(); vi.unstubAllGlobals(); vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }) })

const invoke = (channel: string, ...args: unknown[]) => mocks.handlers.get(channel)!({ sender }, ...args, { ...session })
const invokeDb = (channel: string, ...args: unknown[]) => invoke(channel, ...args, project.rootPath) as Promise<{ success: boolean; failure?: { code: string }; start?: { execution: ImportRunExecutionLease } }>

async function preparedBatch(): Promise<ImportRunExecutionLease> {
  ImportRunRepository.prepare({ runId: RUN, purpose: 'reference', sourceFingerprint: 'a'.repeat(64), locale: 'zh-CN', sourceDisplay: [{ displayName: '参考小说.txt', mediaType: 'text/plain', size: 1 }], chapters })
  getProjectDb()!.prepare("UPDATE import_runs SET stage='blueprints' WHERE id=?").run(RUN)
  const execution = (await invokeDb('db:import-run-start-resume', RUN, '合成执行器')).start!.execution
  const slot = { runId: RUN, stage: 'blueprints' as const, batchId }
  const begun = await invoke('generation:begin', { operation: 'import-blueprints', uiActionNonce: `blueprints:${batchId}`, modelId: model.id, selectedDraftIds: [], selectedFinalizedDraftIds: [],
    promptKeys: ['infer_single_chapter_blueprint'], skillStages: ['planning'], output: 'structured-data', importSlot: slot, importExecution: { owner: execution.owner, epoch: execution.epoch } } as BeginGenerationRequest) as { handle: MainGenerationRunHandle }
  const executed = await invoke('import-generation:execute', { execution, handle: begun.handle, ordinal: 0, task: { purpose: 'import-blueprints', output: 'structured-data', messages: [{ role: 'user', content: '推演参考小说' }] } }) as { run: { handle: MainGenerationRunHandle } }
  const prepared = await invokeDb('db:import-run-effect-receipt-prepare', { runId: RUN, stage: 'blueprints', batchId, effectKey: `blueprints:${batchId}`, kind: 'chapter-blueprint-range',
    payload: { mode: 'replace-range', operationId: `import-blueprints-${RUN}-1-3`, startChapter: 1, endChapter: 3, generationRunHandle: executed.run.handle,
      blueprints: chapters.map(item => ({ chapterNumber: item.number, title: `推演${item.number}`, role: 'setup', purpose: '推进', keyEvents: '事件', characters: [], suspenseHook: '悬念', userGuidance: '', notes: '', notesUpdatedAt: '' })) } }, execution)
  expect(prepared.success).toBe(true)
  getProjectDb()!.prepare('UPDATE import_runs SET lease_expires_at=0 WHERE id=?').run(RUN)
  return execution
}

function reopen() {
  closeProjectDatabase()
  initProjectDatabase(project.rootPath)
  session = { ...session, leaseId: projectAccess.beginSession(project).leaseId }
}

it('重新打开作品后作品设定变了：继续导入的起点作废失效的 prepared 收据', async () => {
  await preparedBatch()
  getProjectDb()!.prepare("UPDATE project_core SET global_guidance='改过' WHERE id='main'").run()
  reopen()
  await invoke('generation:list-recovery')

  expect((await invokeDb('db:import-run-start-resume', RUN, '继续导入')).success).toBe(true)
  expect(ImportRunRepository.getEffectReceipt(RUN, 'blueprints', batchId)).toBeNull()
}, 60_000)

it('重新打开作品后来源没变：继续导入的起点保留 prepared 收据', async () => {
  await preparedBatch()
  reopen()
  await invoke('generation:list-recovery')

  expect((await invokeDb('db:import-run-start-resume', RUN, '继续导入')).success).toBe(true)
  expect(ImportRunRepository.getEffectReceipt(RUN, 'blueprints', batchId)?.state).toBe('prepared')
}, 60_000)

it.each([
  ['作品设定变了', () => { getProjectDb()!.prepare("UPDATE project_core SET global_guidance='改过' WHERE id='main'").run() }, null],
  ['来源没变', () => {}, 'prepared'],
] as const)('重启后第一个动作就是继续导入（%s）：起点不因生成服务还没就绪而失败', async (_label, change, expected) => {
  await preparedBatch()
  change()
  reopen()

  const started = await invokeDb('db:import-run-start-resume', RUN, '继续导入')
  expect(started.failure).toBeUndefined()
  expect(started.success).toBe(true)
  expect(ImportRunRepository.getEffectReceipt(RUN, 'blueprints', batchId)?.state ?? null).toBe(expected)
}, 60_000)
