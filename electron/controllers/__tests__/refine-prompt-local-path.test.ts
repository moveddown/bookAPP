import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelProfile, ProjectSessionContext } from '../../../src/shared/ipc-channels'
import type { MainGenerationRunHandle } from '../../../src/services/generation/generation-runtime'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const mocks = vi.hoisted(() => ({ handlers: new Map<string, Handler>(), globalRoot: '', fullAtUnits: Infinity, seenUnits: [] as number[] }))
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => mocks.handlers.set(channel, handler) } }))
vi.mock('../../services/app-data-locator', async importOriginal => ({ ...await importOriginal<typeof import('../../services/app-data-locator')>(), getGlobalDataRoot: () => mocks.globalRoot }))
vi.mock('../kb-controller', () => ({ getEmbeddingConfig: () => null, getRerankConfig: () => ({ kind: 'none', reason: 'not-configured' }) }))
vi.mock('../../../src/services/workflows/commands/review-revision-materials', async importOriginal => {
  const original = await importOriginal<typeof import('../../../src/services/workflows/commands/review-revision-materials')>()
  return { ...original, selectFrozenReviewRevisionMaterials: (...[frozen, current, admission, units, copies]: Parameters<typeof original.selectFrozenReviewRevisionMaterials>) => {
    mocks.seenUnits.push(units)
    return original.selectFrozenReviewRevisionMaterials(frozen, current, admission, units >= mocks.fullAtUnits ? 1e9 : units, copies)
  } }
})
import { registerGenerationController } from '../generation-controller'
import { registerDatabaseController } from '../db-controller'
import { ModelExecutionLeaseRegistry } from '../../services/model-execution-lease'
import { projectAccess } from '../../services/project-access'
import { closeProjectDatabase, createProjectDatabase, getProjectDb, initProjectDatabase } from '../../database'
import { RefineDraftCommand } from '../../../src/services/workflows/commands/refine-draft.command'
import { createReviewRevisionRecoveryWorkflow } from '../../../src/services/workflows/review-revision-recovery-workflow'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { GenerationRunRepository, textHash } from '../../repositories/generation-run-repository'
import { ChapterPromptBuilder } from '../../../src/services/prompts/prompt-builder'
import { useProjectStore } from '../../../src/stores/project-store'
import type { StepCallbacks, WorkflowContext } from '../../../src/stores/workflow-store'
import { shown } from '../../../src/i18n/__tests__/shown-locale'

const MARKER = '作者私人文件夹'
const prose = (light: string) => Array.from({ length: 12 }, (_, index) => `林岚登上北塔第${index + 1}层，${light}照亮石阶，她记下墙上第${index + 1}道刻痕，又继续往上走。`)
const SOURCE = prose('灯火').join('\n\n'), REVISED = prose('月光').join('\n\n')
const REVISED_START = prose('月光').slice(0, 7).join('\n\n'), REVISED_END = prose('月光').slice(7).join('\n\n')
const model: ModelProfile = { id: 'fixture', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1',
  baseUrl: 'https://api.openai.com/v1', apiKey: 'synthetic-only', maxTokens: 4096, temperature: 0.7, purposes: ['generation'] }
const callbacks: StepCallbacks = { log: () => {}, setProgress: () => {}, appendText: () => {}, replaceText: () => {} }
const stubs: Record<string, unknown> = { 'prompt:load-global': { templates: [], diagnostics: [] }, 'fs:check-exists': false, 'fs:list-dir': [] }
const sender = { isDestroyed: () => false, send: () => {} }

type Reply = { content: string; finish: 'stop' | 'length' } | 'never'
type Interruption = '已绑定未发出' | '已预留未发出' | '已发出没收到回复' | '写到一半' | '结果已返回未保存'
const INTERRUPTIONS: Interruption[] = ['已绑定未发出', '已预留未发出', '已发出没收到回复', '写到一半', '结果已返回未保存']
let root: string, session: ProjectSessionContext, handle: MainGenerationRunHandle | undefined
let replies: Reply[], requests: string[], closeAt: ((channel: string) => boolean) | undefined
let appClosed: Promise<void>, closeApp: () => Promise<never>
let crashed: { file: string; image: Buffer } | undefined

beforeAll(() => {
  registerGenerationController({ modelExecutionLeases: new ModelExecutionLeaseRegistry({ loadModel: () => model }), loadModel: () => model, rememberContextWindow: () => {} })
  registerDatabaseController()
})

function launchApp() {
  let closed = false, announceClosed = () => {}
  const close = () => { closed = true; announceClosed(); return new Promise<never>(() => {}) }
  replies = []; requests = []; closeAt = undefined; appClosed = new Promise(resolve => { announceClosed = resolve }); closeApp = close
  vi.stubGlobal('window', { aiNovelAPI: { on: () => () => {}, invoke: async (channel: string, ...args: unknown[]) => {
    if (closed || closeAt?.(channel)) return close()
    if (channel in stubs) return stubs[channel]
    const result = await mocks.handlers.get(channel)!({ sender }, ...args)
    if (channel === 'generation:begin' || channel === 'generation:bind-material-decision') handle = (result as { handle: MainGenerationRunHandle }).handle
    return result
  } } })
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    requests.push(init.body)
    const reply = replies.shift()!
    if (reply === 'never') return close()
    return { ok: true, body: new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.content }, finish_reason: reply.finish }] })}\n\ndata: [DONE]\n\n`))
      controller.close()
    } }) }
  })
}

function openProject(project: { projectId: string; rootPath: string }) {
  initProjectDatabase(project.rootPath)
  const lease = projectAccess.beginSession(project as Parameters<typeof projectAccess.beginSession>[0])
  session = { projectId: project.projectId, projectPath: project.rootPath, leaseId: lease.leaseId }
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId,
    name: '合成小说', novelConfig: { writingLanguage: 'zh-CN', wordsPerChapter: 300 } } as never })
}

const context = (): WorkflowContext => ({ runId: crypto.randomUUID(), projectPath: session.projectPath, projectSession: session,
  writingLanguage: 'zh-CN', uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), generationModelId: model.id, cancelled: false, data: {} })

function refine(chapterNumber = 1) {
  return new RefineDraftCommand({ draftPath: 'ai-novel://draft/1', draftContent: SOURCE, chapterNumber,
    sourceDraft: { id: 1, chapterNumber, version: 1, status: 'draft', contentRevision: 1 },
    chapterInfo: { projectPath: session.projectPath, chapterNumber, title: '北塔', role: '', purpose: '推进', keyEvents: '林岚进塔', characters: ['林岚'] },
  }).execute({ step: {}, context: context(), callbacks })
}

async function interruptRefine(interruption: Interruption, chapterNumber = 1) {
  let executions = 0
  replies = interruption === '已发出没收到回复' ? ['never']
    : interruption === '写到一半' ? [{ content: REVISED_START, finish: 'length' }]
    : [{ content: REVISED, finish: 'stop' }]
  closeAt = channel => {
    if (interruption === '结果已返回未保存') return channel === 'review-revision:commit-revision'
    if (channel !== 'generation:execute') return false
    executions++
    return interruption === '已绑定未发出' || interruption === '写到一半' && executions === 2
  }
  if (interruption === '已预留未发出') vi.spyOn(GenerationRunRepository.prototype, 'markDispatched').mockImplementationOnce(() => {
    expect(getProjectDb()!.prepare("SELECT json_extract(attempt_json,'$.status') FROM generation_attempts").pluck().all()).toEqual(['reserved'])
    crashed = { file: getProjectDb()!.name, image: getProjectDb()!.serialize() }
    void closeApp()
    throw new Error('进程已退出')
  })
  await Promise.race([appClosed, refine(chapterNumber).then(() => { throw new Error('修稿应当在中断点停下') })])
}

async function interruptRefineFromV155(interruption: Interruption, chapterNumber = 1) {
  const withChapterInfo = ChapterPromptBuilder.prototype.withChapterInfo
  const v155 = vi.spyOn(ChapterPromptBuilder.prototype, 'withChapterInfo').mockImplementation(function (this: ChapterPromptBuilder, info) {
    return withChapterInfo.call(this, { projectPath: session.projectPath, ...info as object })
  })
  await interruptRefine(interruption, chapterNumber)
  v155.mockRestore()
}

function reopenApp(moveTo?: string) {
  closeProjectDatabase(); projectAccess.invalidateCurrentSession()
  if (crashed) {
    for (const suffix of ['-wal', '-shm']) fs.rmSync(crashed.file + suffix, { force: true })
    fs.writeFileSync(crashed.file, crashed.image)
  }
  let projectPath = session.projectPath
  if (moveTo) {
    projectPath = path.join(root, moveTo)
    fs.renameSync(session.projectPath, projectPath)
  }
  launchApp()
  openProject(projectAccess.probeExistingProject(projectPath) as { projectId: string; rootPath: string })
}

async function resume(interruption: Interruption) {
  replies = interruption === '写到一半' ? [{ content: REVISED_END, finish: 'stop' }] : [{ content: REVISED, finish: 'stop' }]
  const workflow = await createReviewRevisionRecoveryWorkflow(session, handle!)
  await workflow.steps[0]!.executor({} as never, context(), callbacks)
}

const savedRevisions = () => getProjectDb()!.prepare('SELECT c.body FROM revisions r JOIN contents c ON c.id=r.content_id').pluck().all()
const requestsWithPath = () => requests.filter(body => body.includes(MARKER))
const sentPrompt = () => (JSON.parse(requests[0]!) as { messages: { role: string; content: string }[] }).messages.find(message => message.role === 'user')!.content

beforeEach(() => {
  const cache = path.resolve('.runtime/.cache/t1218')
  fs.mkdirSync(cache, { recursive: true })
  root = fs.mkdtempSync(path.join(cache, 'r-'))
  mocks.globalRoot = path.join(root, 'global'); fs.mkdirSync(mocks.globalRoot)
  handle = undefined; crashed = undefined
  mocks.fullAtUnits = Infinity; mocks.seenUnits = []
  launchApp()
  const project = projectAccess.createProject(root, MARKER)
  createProjectDatabase(project.rootPath)
  openProject(project)
  const db = getProjectDb()!
  db.exec(`INSERT INTO project_core(id,project_name,global_guidance,words_per_chapter) VALUES('main','合成小说','保留作者事实',300);
    INSERT INTO blueprints(chapter_number,title,role,purpose,key_events,characters) VALUES(1,'北塔','开端','推进','林岚进塔','["林岚"]')`)
  db.prepare('INSERT INTO contents(id,body) VALUES(1,?)').run(SOURCE)
  db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,400)")
})

afterEach(() => {
  closeProjectDatabase(); projectAccess.invalidateCurrentSession()
  useProjectStore.setState({ currentProject: null })
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('修稿请求不带作品在本机的路径（#1218）', () => {
  it('发出的请求里没有作品路径，章节信息其余字段和顺序不变', async () => {
    replies = [{ content: REVISED, finish: 'stop' }]
    await refine()

    expect(requests).toHaveLength(1)
    expect(requestsWithPath()).toEqual([])
    expect(sentPrompt()).toContain(JSON.stringify({ chapterNumber: 1, title: '北塔', role: '开端', purpose: '推进', characters: ['林岚'], keyEvents: '林岚进塔' }, null, 2))
    expect(savedRevisions()).toEqual([REVISED])
  })

  it.each(INTERRUPTIONS)('新开跑的修稿%s，移动作品文件夹后仍能续跑并保存', async interruption => {
    await interruptRefine(interruption)
    reopenApp(`${MARKER}搬家后`)
    await resume(interruption)

    expect(requestsWithPath()).toEqual([])
    expect(savedRevisions()).toEqual([REVISED])
  })

  it.each(INTERRUPTIONS)('v1.5.5 开跑的修稿%s，更新后仍能续跑并保存', async interruption => {
    await interruptRefineFromV155(interruption)
    reopenApp()
    await resume(interruption)

    expect(savedRevisions()).toEqual([REVISED])
  })

  it.each<Interruption>(['已发出没收到回复', '写到一半'])('v1.5.5 开跑的修稿%s，续跑的请求不再带路径', async interruption => {
    await interruptRefineFromV155(interruption)
    expect(requestsWithPath()).toHaveLength(1)
    reopenApp()
    await resume(interruption)

    expect(requests).toHaveLength(1)
    expect(requestsWithPath()).toEqual([])
  })

  it.each<Interruption>(['已绑定未发出', '已预留未发出'])('v1.5.5 开跑的修稿%s，续跑和自动续写都不带路径，也不留下旧的未完成运行', async interruption => {
    await interruptRefineFromV155(interruption)
    expect(requests).toEqual([])
    reopenApp()
    replies = [{ content: REVISED_START, finish: 'length' }, { content: REVISED_END, finish: 'stop' }]
    const workflow = await createReviewRevisionRecoveryWorkflow(session, handle!)
    await workflow.steps[0]!.executor({} as never, context(), callbacks)

    expect(requests.map(body => body.includes(MARKER))).toEqual([false, false])
    expect(savedRevisions()).toEqual([REVISED])
    expect(getProjectDb()!.prepare("SELECT status FROM generation_runs WHERE status IN ('running','paused')").pluck().all()).toHaveLength(1)
  })

  it('v1.5.5 开跑时放不下的历史章节，续写时也不会多带上', async () => {
    const history = '陈伯在南堤守了一夜，天亮时把断绳收进木箱。'
    getProjectDb()!.prepare('INSERT INTO contents(id,body) VALUES(2,?)').run(history)
    getProjectDb()!.exec(`UPDATE drafts_all SET chapter_number=3 WHERE id=1; UPDATE blueprints SET chapter_number=3;
      INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(2,1,1,'draft',2,20)`)
    FinalizationRepository.commit({ finalizationId: '定稿1', draftId: 2, chapterNumber: 1, chapterTitle: '南堤', content: history,
      contentHash: textHash(history), contentRevision: 1, targetFileName: '第一章.txt' })
    mocks.fullAtUnits = 0
    await interruptRefineFromV155('写到一半', 3)
    mocks.fullAtUnits = mocks.seenUnits[0]!
    reopenApp()
    await resume('写到一半')

    expect(requests).toHaveLength(1)
    expect(requests[0]).not.toContain(history)
    expect(savedRevisions()).toEqual([REVISED])
  })

  it.each(INTERRUPTIONS)('v1.5.5 开跑的修稿%s，作者后来改了蓝图就拒绝续跑', async interruption => {
    await interruptRefineFromV155(interruption)
    reopenApp()
    getProjectDb()!.prepare("UPDATE blueprints SET purpose='作者后来改了目的' WHERE chapter_number=1").run()

    await expect(resume(interruption)).rejects.toThrow('GENERATION_REVIEW_SOURCE_CHANGED')
    expect(requests).toEqual([])
    expect(savedRevisions()).toEqual([])
  })
})
