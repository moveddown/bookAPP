import { FinalizationRepository } from '../../repositories/finalization-repository'
import { SummaryRepository } from '../../repositories/summary-repository'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reviewRevisionAuthorMaterial, reviewRevisionContextV2, type PrepareReviewRevisionRequest } from '../../../src/shared/review-revision-generation'
import { serializeHumanConfirmedReviewSnapshot } from '../../../src/shared/human-confirmed-review'
import { initializeLegacyBaselineSchema } from '../../migrations/baseline-schema'
import { CURRENT_DESKTOP_SCHEMA_VERSION, getDesktopMigrationRegistry } from '../../migrations/desktop-registry'
import { migrateSchema } from '../../migrations/runner'
import { SqliteSchemaAdapter } from '../../migrations/sqlite-schema-adapter'
import { getProjectDb } from '../../database'
import { ReviewRepository } from '../../repositories/review-repository'
import { textHash } from '../../repositories/generation-run-repository'
import { captureReviewRevisionContext, reviewRevisionRequest } from '../review-revision-context'
import { commitAuthorCharacterRoster } from '../character-roster-author'
import { CharacterRosterRepository, refreshCharacterIdentityProjection } from '../../repositories/character-roster-repository'
import { readCharacterContinuityNodes, readCharacterContinuityTimeline } from '../../repositories/character-continuity-repository'
import { characterTimelinePromptLines } from '../../../src/shared/character-timeline-prompt'
import { characterTimeline } from '../../../src/shared/character-continuity'
import { insertContinuityBaseline } from '../../migrations/m08-continuity-foundation'
vi.mock('../../database', () => ({ getProjectDb: vi.fn() }))
const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const connections: import('better-sqlite3').Database[] = []
afterEach(() => { connections.splice(0).forEach(db => db.close()); vi.resetAllMocks() })
const PROJECT_ID = '合成项目'
function fixture() {
  const db = new Database(':memory:'); connections.push(db)
  initializeLegacyBaselineSchema(db)
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)
  vi.mocked(getProjectDb).mockReturnValue(db)
  db.exec("INSERT INTO project_core(id,project_name,worldbuilding) VALUES('main','合成项目','作者世界设定'); INSERT INTO contents(id,body) VALUES(1,' 原稿\r\n结尾 '); INSERT INTO drafts_all(id,chapter_number,version,status,content_id) VALUES(1,2,1,'draft',1)")
  const request: PrepareReviewRevisionRequest = { operation: 'review-chapter', draftId: 1,
    expectedDraft: { chapterNumber: 2, version: 1, status: 'draft', contentHash: textHash(' 原稿\r\n结尾 ') },
    authorInputs: [{ id: 'review-focus', text: ' 保留原文\r\n ' }], uiLocale: 'zh-CN' }
  return { db, request, capture: () => captureReviewRevisionContext(db, request, PROJECT_ID).materials }
}

function confirmation(f: ReturnType<typeof fixture>) {
  const source = f.capture().source
  const original = ReviewRepository.create({ baseDraftId: 1, content: '{"summary":"原始 AI 意见"}', expectedSource: source }, f.db)
  const content = serializeHumanConfirmedReviewSnapshot({ kind: 'human-confirmed-review', schemaVersion: 1,
    sourceReviewId: original.id, sourceDraft: source, summary: '作者确认', authorGuidance: '保持动机',
    items: [{ category: '情节', severity: 'warning', description: '修复因果', decision: 'apply', origin: 'ai' },
      { category: '风格', severity: 'warning', description: '不要采用此项', decision: 'ignore', origin: 'author' }] })
  const saved = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: source }, f.db)
  Object.assign(f.request, { operation: 'refine-from-review', authorInputs: [], reviewSourceId: saved.id, confirmedReviewContent: content })
  return { source, original, saved, content }
}
describe('审修上下文实际 SQLite 捕获', () => {
  it('从主进程作者世界设定与活跃角色备注冻结本章必现，来源变化产生新清单', () => {
    const f = fixture()
    f.db.exec("UPDATE project_core SET world_setting='普通背景。\n【第2章必现】城门在正文开启\n【第3章必现】钟楼倒塌' WHERE id='main'")
    f.db.prepare('INSERT INTO characters(character_id,name,retired,notes) VALUES(?,?,?,?)')
      .run('active', '林岚', 0, '【第2章必现】林岚看见铜钥匙')
    f.db.prepare('INSERT INTO characters(character_id,name,retired,notes) VALUES(?,?,?,?)')
      .run('retired', '旧人', 1, '【第2章必现】旧人出现')
    expect(f.capture().frozenGoals).toMatchObject({ coverage: 'complete', items: [
      { text: '城门在正文开启' }, { text: '林岚看见铜钥匙' },
    ] })
    f.db.exec("UPDATE project_core SET world_setting='普通背景。' WHERE id='main'")
    expect(f.capture().frozenGoals.items.map(item => item.text)).toEqual(['林岚看见铜钥匙'])
    f.db.prepare('UPDATE contents SET body=? WHERE id=1').run('来源已变')
    expect(f.capture).toThrow('GENERATION_REVIEW_SOURCE_CHANGED')
  })

  it.each(['contentHash', 'version', 'status', 'chapterNumber', 'id', 'old-version'] as const)('拒绝 UI 来源失配 %s', key => {
    const f = fixture()
    if (key === 'id') f.request.draftId = 999
    else if (key === 'old-version') f.db.exec("INSERT INTO drafts_all(chapter_number,version,status,content_id) VALUES(2,2,'draft',1)")
    else Object.assign(f.request.expectedDraft, { [key]: key === 'contentHash' ? textHash('别稿') : key === 'status' ? 'finalized' : 9 })
    expect(f.capture).toThrow('GENERATION_REVIEW_SOURCE_CHANGED')
  })
  it('保留作者输入字节并隔离调用方后续改动', () => {
    const f = fixture(), context = f.capture()
    f.request.authorInputs[0]!.text = '后来编辑'
    expect(context.authorInputs[0]!.text).toBe(' 保留原文\r\n ')
    expect(reviewRevisionRequest(context).expectedDraft).toEqual(f.request.expectedDraft)
    f.request.operation = 'refine-draft'; f.request.authorInputs = [{ id: 'user-prompt', text: '直接改稿' }, { id: 'merged-guidance', text: '作者指导' }]
    expect(f.capture().authorInputs).toEqual(f.request.authorInputs)
  })
  it.each(['user-prompt', 'candidate', 'merged-guidance'])('审稿拒绝越界作者输入 %s', id => {
    const f = fixture(); f.request.authorInputs = [{ id, text: '候选不能冒充作者' }]
    expect(f.capture).toThrow('GENERATION_REVIEW_CONTEXT_INVALID')
  })
  it('只采纳活跃 ID 的作者状态，不采纳派生或退休状态', () => {
    const f = fixture()
    for (const [id, retired, kind, location] of [['active', 0, 'author', '北塔'], ['retired', 1, 'author', '旧站'], ['derived', 0, 'legacy', '猜测地点']] as const) {
      f.db.prepare('INSERT INTO characters(character_id,name,retired,cs_updated_at_chapter,cs_location,cs_provenance) VALUES(?,?,?,1,?,?)')
        .run(id, id, retired, location, JSON.stringify({ location: { kind, chapterNumber: 1 } }))
    }
    insertContinuityBaseline(f.db)
    const context = f.capture()
    expect(context.characterStates).toContain('北塔'); expect(context.characterStates).not.toContain('旧站'); expect(context.characterStates).not.toContain('猜测地点')
  })
  it('冻结当前及后五章蓝图和目标，历史原文无凭据不变成事实', () => {
    const f = fixture()
    f.db.exec("INSERT INTO contents(id,body) VALUES(2,'历史正文'); INSERT INTO drafts_all(chapter_number,version,status,content_id) VALUES(1,1,'finalized',2)")
    for (const chapter of [1,2,3,7,8]) f.db.prepare('INSERT INTO blueprints(chapter_number,title,key_events) VALUES(?,?,?)').run(chapter, '合成章节', '林岚抵达北塔')
    const context = f.capture()
    expect(context.blueprints.map(row => row.chapterNumber)).toEqual([2,3,7])
    expect(context.history).toEqual([expect.objectContaining({ content: '历史正文' })])
    expect(context.history[0]!.identity).toEqual({ projectId: '合成项目',
      sourceId: 'finalized:2', revision: 2, contentHash: textHash('历史正文'), provenance: 'legacy' })
    expect(context.history[0]!.projection).toBeUndefined(); expect(context.preflightFindings).toEqual([])
    f.db.exec("UPDATE blueprints SET key_events='作者新目标'")
    expect(f.capture().frozenGoals).not.toEqual(context.frozenGoals)
    expect(context.worldbuilding).toBe('作者世界设定')
  })
  it('审稿材料里的蓝图带上作者填的本章起点、终点、不要写、视角人物，没填的不出现', () => {
    const f = fixture()
    const bridge = { startState: '林舟刚逃出地牢', endState: '两人在渡口会合', mustAvoid: '不要揭示苏晚的身份', povCharacter: '林舟' }
    f.db.prepare("INSERT INTO blueprints(chapter_number,title,start_state,end_state,must_avoid,pov_character) VALUES(2,'第二章',?,?,?,?),(3,'第三章','','','','')")
      .run(bridge.startState, bridge.endState, bridge.mustAvoid, bridge.povCharacter)
    const [current, next] = f.capture().blueprints
    expect(current).toMatchObject(bridge)
    expect(Object.keys(next!)).toEqual(['chapterNumber', 'title', 'role', 'purpose', 'keyEvents', 'characters', 'suspenseHook', 'userGuidance', 'notes'])
  })

  it('审稿开始时把本章「不要写」逐条冻结进目标，之后作者再改也不影响这次审稿', () => {
    const f = fixture()
    f.db.prepare("INSERT INTO blueprints(chapter_number,title,key_events,must_avoid) VALUES(2,'第二章','两人在渡口会合',?)").run('不要揭示苏晚的身份\n反派不露面')
    const frozen = f.capture().frozenGoals
    expect(frozen.items).toEqual([
      { id: 'ch2:keyEvents:1', text: '两人在渡口会合' },
      { id: 'ch2:avoid:1', text: '本章不要写：不要揭示苏晚的身份' },
      { id: 'ch2:avoid:2', text: '本章不要写：反派不露面' },
    ])
    f.db.exec("UPDATE blueprints SET must_avoid='' WHERE chapter_number=2")
    expect(frozen.items).toHaveLength(3)
    expect(f.capture().frozenGoals.items.map(item => item.id)).toEqual(['ch2:keyEvents:1'])
  })

  it('确认快照关联原 AI row，同 ID 的另一全局库不能混入', () => {
    const f = fixture(), c = confirmation(f)
    const wrong = new Database(f.db.serialize()); connections.push(wrong)
    wrong.exec("UPDATE contents SET body='错误全局库'")
    vi.mocked(getProjectDb).mockReturnValue(wrong)
    const context = f.capture()
    expect(context.confirmation?.originalReviewContentHash).toBe(textHash('{"summary":"原始 AI 意见"}'))
    expect(context.confirmation?.snapshot.items.map(item => item.decision)).toEqual(['apply','ignore'])
    expect(context.confirmation?.reviewSourceId).toBe(c.saved.id)
  })
  it.each(['bad-json','changed-confirmation','ignored-only','wrong-original-source'])('拒绝确认凭据错误 %s', kind => {
    const f = fixture(), c = confirmation(f)
    if (kind === 'bad-json') f.request.confirmedReviewContent = '{'
    if (kind === 'changed-confirmation') f.request.confirmedReviewContent = c.content.replace('保持动机','不同作者指导')
    if (kind === 'ignored-only') {
      const content = c.content.replaceAll('"apply"','"ignore"')
      f.db.prepare('UPDATE contents SET body=? WHERE id=(SELECT content_id FROM reviews WHERE id=?)').run(content,c.saved.id)
      f.request.confirmedReviewContent = content
    }
    if (kind === 'wrong-original-source') f.db.prepare('UPDATE reviews SET source_content=? WHERE id=?').run('别稿',c.original.id)
    expect(f.capture).toThrow('GENERATION_REVIEW_CONFIRMATION_CHANGED')
  })
})

it('当前投影提供预检事实，失效或 legacy 投影只保留同一原文', () => {
  const f = fixture(), prose = '林岚已经死亡。'
  f.db.exec("INSERT INTO characters(character_id,name) VALUES('lin','林岚'); INSERT INTO contents(id,body) VALUES(2,'待定稿'); INSERT INTO drafts_all(id,chapter_number,version,status,content_id) VALUES(2,1,1,'draft',2)")
  f.db.prepare('INSERT INTO blueprints(chapter_number,title,characters,key_events) VALUES(2,?,?,?)').run('归来', JSON.stringify(['林岚']), '林岚归来')
  FinalizationRepository.commit({ finalizationId: 'context-final', draftId: 2, chapterNumber: 1,
    chapterTitle: '告别', content: prose, contentHash: textHash(prose), contentRevision: 1, targetFileName: '1.txt' })
  const generation = f.db.prepare("SELECT generation FROM continuity_projection_meta WHERE id='main'").pluck().get() as number
  SummaryRepository.saveFinalizedContinuity({ draftId: 2, chapterNumber: 1, chapterNotes: '告别',
    projectionGeneration: generation, source: { draftId: 2, chapterNumber: 1, finalizationId: 'context-final', contentHash: textHash(prose) },
    facts: [{ category: 'character-state', entities: ['林岚'], statement: prose, evidence: prose, sourceChapter: 1,
      characterRefs: [{ characterId: 'lin', displayNameSnapshot: '林岚' }] }] })
  const current = f.capture()
  expect(current.history[0]!.projection?.sourceStatus).toBe('current')
  expect(current.preflightFindings).toHaveLength(1)
  f.db.exec('UPDATE continuity_projection_meta SET generation=generation+1,stale_from_chapter=1')
  const stale = f.capture()
  expect(stale.history[0]!.content).toBe(prose); expect(stale.history[0]!.projection).toBeUndefined()
  expect(stale.preflightFindings).toEqual([])
  expect(current.preflightFindings).toHaveLength(1)
  f.db.exec("UPDATE summary_snapshots_all SET source_finalization_id='',source_content_hash=''")
  expect(f.capture().history[0]!.projection).toBeUndefined()
})

it('accepts a reviewed current draft and same-hash archived predecessor, but refuses changed history or newer authority', () => {
 const f=fixture()
 f.db.exec("UPDATE drafts_all SET status='reviewed' WHERE id=1; INSERT INTO contents(id,body) VALUES(2,'前驱正文'); INSERT INTO drafts_all(id,chapter_number,version,status,content_id) VALUES(2,1,1,'archived',2)")
 f.request.expectedDraft.status='reviewed'
 f.db.prepare('UPDATE drafts_all SET source_dependencies=? WHERE id=1').run(JSON.stringify([{kind:'candidate',draftId:2,contentHash:textHash('前驱正文')}]))
 expect(f.capture().predecessor?.content).toBe('前驱正文')
 f.db.prepare('UPDATE contents SET body=? WHERE id=2').run('作者修改')
 expect(f.capture).toThrow('GENERATION_REVIEW_HISTORY_CHANGED')
 f.db.exec("UPDATE contents SET body='前驱正文' WHERE id=2; INSERT INTO drafts_all(chapter_number,version,status,content_id) VALUES(2,2,'reviewed',1)")
 expect(f.capture).toThrow('GENERATION_REVIEW_SOURCE_CHANGED')
})

it('accepts a same-hash predecessor whose final was later replaced', () => {
 const f=fixture()
 f.db.exec("UPDATE drafts_all SET status='reviewed' WHERE id=1; INSERT INTO contents(id,body) VALUES(2,'前驱正文'); INSERT INTO drafts_all(id,chapter_number,version,status,content_id) VALUES(2,1,1,'superseded',2)")
 f.request.expectedDraft.status='reviewed'
 f.db.prepare('UPDATE drafts_all SET source_dependencies=? WHERE id=1').run(JSON.stringify([{kind:'candidate',draftId:2,contentHash:textHash('前驱正文')}]))
 expect(f.capture().predecessor?.content).toBe('前驱正文')
})

describe('写稿时冻结的线索任务进本章审稿目标', () => {
  const task = { planId: 4, title: '青铜钥匙', authorIntent: '交代钥匙来历。', schedule: { kind: 'overdue', chaptersOverdue: 1 } }
  function writtenBy(db: import('better-sqlite3').Database, chapterInfo: Record<string, unknown>, draftId = 1, chapterNumber = 2) {
    db.prepare('INSERT INTO generation_roots(root_action_id,idempotency_key,action_json,budget_json) VALUES(?,?,?,?)')
      .run(`根-${draftId}`, `幂等-${draftId}`, '{}', '{}')
    db.prepare('INSERT INTO generation_runs(run_id,root_action_id,binding_json,status,created_at_ms,open_key) VALUES(?,?,?,?,?,?)')
      .run(`写稿-${draftId}`, `根-${draftId}`, JSON.stringify({ projectId: PROJECT_ID, epoch: '租约', sourceManifest: { operation: 'chapter-draft',
        authorInputs: [{ id: 'draft:chapter-info', text: JSON.stringify(chapterInfo) }, { id: 'draft:target-units', text: '900' }] } }),
      'completed', 1, `开启-${draftId}`)
    db.prepare('INSERT INTO generation_attempts(attempt_id,reservation_id,run_id,root_action_id,attempt_json,usage_receipt_json,invocation_nonce) VALUES(?,?,?,?,?,?,?)')
      .run(`请求-${draftId}`, `预留-${draftId}`, `写稿-${draftId}`, `根-${draftId}`, '{}',
        JSON.stringify({ purpose: 'chapter-draft', draftCommit: { success: true, id: draftId, version: 1, content: '原稿', contentHash: textHash('原稿'), chapterNumber } }), `随机-${draftId}`)
  }

  it('从写出这份草稿的运行记录读冻结任务，只配线索的章覆盖记为完整', () => {
    const f = fixture()
    f.db.prepare('INSERT INTO blueprints(chapter_number,title,key_events) VALUES(2,?,?)').run('第二章', '')
    writtenBy(f.db, { chapterNumber: 2, title: '第二章', threadTasks: [task] })
    const goals = f.capture().frozenGoals
    expect(goals.coverage).toBe('complete')
    expect(goals.items).toEqual([{ id: 'ch2:thread:4', text: expect.stringContaining('青铜钥匙') }])
  })

  it('升级前冻结的只配线索上下文（覆盖记为未配置），续跑重新捕获仍与原上下文相等；作者补了关键事件就不相等', () => {
    const f = fixture()
    f.db.prepare('INSERT INTO blueprints(chapter_number,title,key_events) VALUES(2,?,?)').run('第二章', '')
    writtenBy(f.db, { chapterNumber: 2, title: '第二章', threadTasks: [task] })
    const { materials } = captureReviewRevisionContext(f.db, f.request, PROJECT_ID)
    const legacyMaterials = { ...materials, frozenGoals: { ...materials.frozenGoals, coverage: 'not_configured' as const } }
    const legacy = reviewRevisionContextV2(legacyMaterials, textHash(JSON.stringify(legacyMaterials)))
    const recaptured = captureReviewRevisionContext(f.db, reviewRevisionRequest(legacy), PROJECT_ID, legacy)
    expect(recaptured.frozen).toEqual(legacy)
    expect(recaptured.materials.frozenGoals.coverage).toBe('not_configured')
    const current = captureReviewRevisionContext(f.db, f.request, PROJECT_ID).frozen
    expect(captureReviewRevisionContext(f.db, reviewRevisionRequest(current), PROJECT_ID, current).frozen).toEqual(current)
    f.db.prepare('UPDATE blueprints SET key_events=? WHERE chapter_number=2').run('交还钥匙')
    expect(captureReviewRevisionContext(f.db, reviewRevisionRequest(legacy), PROJECT_ID, legacy).frozen).not.toEqual(legacy)
  })

  it('开写后作者改了线索计划或标为已回收，审稿目标仍按冻结值', () => {
    const f = fixture()
    writtenBy(f.db, { chapterNumber: 2, title: '第二章', threadTasks: [task] })
    const before = f.capture().frozenGoals
    f.db.prepare('INSERT INTO narrative_thread_plans(id,title,type,target_start_chapter,target_end_chapter,author_intent) VALUES(?,?,?,?,?,?)')
      .run(4, '改名后的钥匙', '伏笔', 5, 9, '改了意图')
    expect(f.capture().frozenGoals).toEqual(before)
  })

  it('旧草稿没有冻结任务或找不到写稿记录时，照旧只核对作者目标', () => {
    const f = fixture()
    f.db.prepare('INSERT INTO blueprints(chapter_number,title,key_events) VALUES(2,?,?)').run('第二章', '')
    expect(f.capture().frozenGoals).toEqual({ chapterNumber: 2, coverage: 'not_configured', items: [] })
    writtenBy(f.db, { chapterNumber: 2, title: '第二章' })
    expect(f.capture().frozenGoals.items).toEqual([])
  })

  it('写稿记录里的线索任务段写坏，审稿照常、不加线索目标，并记一行日志', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const f = fixture()
      writtenBy(f.db, { chapterNumber: 2, title: '第二章', threadTasks: [{ ...task, planId: '坏' }] })
      expect(f.capture().frozenGoals.items).toEqual([])
      expect(warn).toHaveBeenCalledTimes(1)
    } finally { warn.mockRestore() }
  })

  it('写稿记录里有本章信息这一项但内容不是文本，按写坏处理并记一行日志', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const f = fixture()
      writtenBy(f.db, { chapterNumber: 2, title: '第二章', threadTasks: [task] })
      f.db.exec("UPDATE generation_runs SET binding_json=json_set(binding_json,'$.sourceManifest.authorInputs[0].text',5)")
      expect(f.capture().frozenGoals.items).toEqual([])
      expect(warn).toHaveBeenCalledTimes(1)
    } finally { warn.mockRestore() }
  })
})

describe('作者给人物状态选了生效章，审修按被审章节取状态', () => {
  const emptyState = { location: '', powerLevel: '', physicalState: '', mentalState: '', keyItems: '', recentEvents: '', updatedAtChapter: 0 }
  function authorSave(db: import('better-sqlite3').Database, operationId: string, state: Partial<typeof emptyState>, stateEffectiveChapter?: number) {
    const read = CharacterRosterRepository.read(db)
    const entries = structuredClone(read.entries)
    const entry = entries.find(item => item.characterId === 'lin')!
    entry.currentState = { ...emptyState, ...entry.currentState, ...state }
    commitAuthorCharacterRoster(db, { operationId, schemaVersion: 1, intent: 'manual_edit', expectedRevision: read.revision,
      expectedIdentityRevision: read.identityRevision, entries, ...(stateEffectiveChapter === undefined ? {} : { stateEffectiveChapter }) },
    { projectId: PROJECT_ID, epoch: '会话' }, () => {})
  }
  function reviewing(chapter: number) {
    const f = fixture()
    for (let planned = 1; planned <= 12; planned++) f.db.prepare('INSERT INTO blueprints(chapter_number,title,key_events) VALUES(?,?,?)').run(planned, '合成章节', '')
    f.db.exec("INSERT INTO characters(character_id,name,role) VALUES('lin','林岚','主角')")
    f.db.transaction(() => refreshCharacterIdentityProjection(f.db))()
    const at = (next: number) => { f.db.prepare('UPDATE drafts_all SET chapter_number=? WHERE id=1').run(next); f.request.expectedDraft.chapterNumber = next }
    at(chapter)
    return { ...f, at, modelSees: () => reviewRevisionAuthorMaterial(f.capture()) }
  }

  it('审第 5 章时，模型拿不到作者设为第 10 章起生效的状态；审第 10 章时拿得到', () => {
    const f = reviewing(5)
    authorSave(f.db, '登基', { mentalState: '已登基为王' }, 10)
    expect(f.modelSees()).not.toContain('已登基为王')
    f.at(10)
    expect(f.modelSees()).toContain('已登基为王 @ch10')
  })

  it('没选生效章的作者状态照常进入审修材料', () => {
    const f = reviewing(5)
    authorSave(f.db, '入塔', { location: '北塔' })
    expect(f.modelSees()).toContain('北塔')
  })

  it('同一字段先有早先的作者值、再设第 10 章起的新值，审第 5 章看到早先的值', () => {
    const f = reviewing(5)
    authorSave(f.db, '入塔', { location: '北塔' })
    authorSave(f.db, '迁都', { location: '王都' }, 10)
    const seen = f.modelSees()
    expect(seen).toContain('北塔'); expect(seen).not.toContain('王都')
  })

  it('角色页时间线照旧在第 10 章显示这条状态', () => {
    const f = reviewing(5)
    authorSave(f.db, '登基', { mentalState: '已登基为王' }, 10)
    expect(readCharacterContinuityTimeline(f.db, 'lin').nodes).toContainEqual(expect.objectContaining({ aspect: 'mentalState', value: '已登基为王', effectiveChapter: 10 }))
  })

  it('升级上来的旧书：作者给升级前就填过的字段选较早生效章，审其后的章看到新值', () => {
    const f = reviewing(10)
    f.db.exec("INSERT INTO contents(id,body) VALUES(20,'第二十章'); INSERT INTO drafts_all(id,chapter_number,version,status,content_id) VALUES(20,20,1,'finalized',20)")
    f.db.prepare("UPDATE characters SET cs_location='北塔',cs_updated_at_chapter=3,cs_provenance=? WHERE character_id='lin'").run(JSON.stringify({ location: { kind: 'author', chapterNumber: 3 } }))
    insertContinuityBaseline(f.db)
    f.db.transaction(() => refreshCharacterIdentityProjection(f.db))()
    expect(f.modelSees()).toContain('北塔 @ch3')
    authorSave(f.db, '迁都', { location: '王都' }, 8)
    const seen = f.modelSees()
    expect(seen).toContain('王都 @ch8'); expect(seen).not.toContain('北塔')
    f.at(5)
    expect(f.modelSees()).toContain('北塔 @ch3')
    const writing = (chapter: number) => characterTimelinePromptLines({ nodes: readCharacterContinuityNodes(f.db), chapter, characterIds: ['lin'], currentNames: new Map(), language: 'zh-CN' }).lin
    expect(writing(10)!.join()).toContain('王都'); expect(writing(5)!.join()).toContain('北塔')
    expect(characterTimeline(readCharacterContinuityTimeline(f.db, 'lin').nodes).map(({ chapter, changes }) => [chapter, changes.map(change => change.value)]))
      .toEqual([[8, ['王都']], [3, ['北塔']]])
  })

  it('没升级的书照旧顺延：字段已有第 11 章的作者值，再选第 8 章存成第 11 章', () => {
    const f = reviewing(10)
    authorSave(f.db, '远行', { location: '北塔' }, 11)
    authorSave(f.db, '迁都', { location: '王都' }, 8)
    expect(f.modelSees()).not.toContain('王都')
    f.at(11)
    expect(f.modelSees()).toContain('王都 @ch11')
  })

  it('在途审稿续跑：之后才生效的状态不改变冻结材料，当章已生效的改动会让续跑按材料变化拒绝', () => {
    const f = reviewing(5)
    authorSave(f.db, '入塔', { location: '北塔' })
    const frozen = () => captureReviewRevisionContext(f.db, f.request, PROJECT_ID).frozen
    const before = frozen()
    authorSave(f.db, '登基', { mentalState: '已登基为王' }, 10)
    expect(frozen()).toEqual(before)
    authorSave(f.db, '受伤', { physicalState: '左臂负伤' }, 5)
    expect(frozen()).not.toEqual(before)
  })
})
